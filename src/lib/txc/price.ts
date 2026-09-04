// TXC fiat price. Primary source: CoinMarketCap via server function
// (CMC_API_KEY). Fallback: mempool.texitcoin.org `/api/v1/prices`.
import { TXC_API_BASE } from "./network";
import { getTxcPrice, getTokenUsdPrice } from "../price.functions";
import { TOKEN_PRICE_FEEDS } from "./tokens";

export interface PriceSnapshot {
  time: number;
  USD: number;
  EUR?: number;
  GBP?: number;
  CAD?: number;
  AUD?: number;
  JPY?: number;
}

let cached: { at: number; data: PriceSnapshot } | null = null;
const TTL_MS = 60_000;

function isValid(data: PriceSnapshot | null): data is PriceSnapshot {
  return !!data && typeof data.USD === "number" && isFinite(data.USD) && data.USD > 0;
}

export async function fetchTxcPrice(): Promise<PriceSnapshot | null> {
  if (cached && Date.now() - cached.at < TTL_MS) return cached.data;
  try {
    const data = await getTxcPrice();
    if (isValid(data)) {
      cached = { at: Date.now(), data };
      return data;
    }
  } catch {
    // fall through to explorer
  }
  try {
    const res = await fetch(`${TXC_API_BASE}/v1/prices`);
    if (!res.ok) return cached?.data ?? null;
    const data = (await res.json()) as PriceSnapshot;
    if (!isValid(data)) return cached?.data ?? null;
    cached = { at: Date.now(), data };
    return data;
  } catch {
    return cached?.data ?? null;
  }
}

export function formatUsd(usd: number | null | undefined): string {
  if (usd == null || !isFinite(usd)) return "—";
  const abs = Math.abs(usd);
  const digits = abs >= 1000 ? 0 : abs >= 1 ? 2 : abs >= 0.01 ? 4 : 6;
  return `$${usd.toLocaleString(undefined, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
}

export function satsToUsd(sats: number, usdPerTxc: number | null | undefined): number | null {
  if (usdPerTxc == null || !isFinite(usdPerTxc)) return null;
  return (sats / 1e8) * usdPerTxc;
}

// ---------- Omni token fiat values ----------

const tokenPriceCache = new Map<number, { at: number; usd: number | null }>();

/** USD price for one unit of an Omni token, or null when it has no price feed. */
export async function fetchTokenUsdPrice(propertyId: number): Promise<number | null> {
  const hit = tokenPriceCache.get(propertyId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.usd;
  const feed = TOKEN_PRICE_FEEDS[propertyId];
  if (!feed) return null;
  let usd: number | null = null;
  if (feed.type === "fixed") {
    usd = feed.usd;
  } else {
    try {
      usd = await getTokenUsdPrice({ data: { slug: feed.slug } });
    } catch {
      usd = hit?.usd ?? null;
    }
  }
  tokenPriceCache.set(propertyId, { at: Date.now(), usd });
  return usd;
}

/** Total USD value of a token balance given the per-unit price. */
export function tokenUsdValue(
  raw: string,
  divisible: boolean,
  usdPerToken: number | null | undefined,
): number | null {
  if (usdPerToken == null || !isFinite(usdPerToken)) return null;
  const units = Number(raw);
  if (!isFinite(units)) return null;
  return (units / (divisible ? 1e8 : 1)) * usdPerToken;
}

