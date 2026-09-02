// TXC fiat price. Primary source: CoinMarketCap via server function
// (CMC_API_KEY). Fallback: mempool.texitcoin.org `/api/v1/prices`.
import { TXC_API_BASE } from "./network";
import { getTxcPrice } from "../price.functions";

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

