// TXC fiat price via CoinMarketCap. Server-only — CMC_API_KEY lives in
// process.env and never reaches the browser.
import { createServerFn } from "@tanstack/react-start";
import { TOKEN_PRICE_FEEDS } from "@/lib/txc/tokens";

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

// TEXITcoin listing on CoinMarketCap.
const CMC_SLUG = "texitcoin";

const slugCache = new Map<string, { at: number; usd: number | null }>();

async function fetchCmcUsd(slug: string): Promise<number | null> {
  const hit = slugCache.get(slug);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.usd;
  const key = process.env.CMC_API_KEY;
  if (!key) return null;
  try {
    const res = await fetch(
      `https://pro-api.coinmarketcap.com/v2/cryptocurrency/quotes/latest?slug=${encodeURIComponent(slug)}&convert=USD`,
      { headers: { "X-CMC_PRO_API_KEY": key, Accept: "application/json" } },
    );
    if (!res.ok) {
      console.error(`[cmc] quotes failed for ${slug}: HTTP ${res.status}`);
      return hit?.usd ?? null;
    }
    const j = (await res.json()) as {
      data?: Record<string, { quote?: { USD?: { price?: number } } }>;
    };
    const first = j.data ? Object.values(j.data)[0] : undefined;
    const usd = first?.quote?.USD?.price;
    const valid = typeof usd === "number" && isFinite(usd) && usd > 0;
    const value = valid ? usd : null;
    slugCache.set(slug, { at: Date.now(), usd: value });
    return value ?? hit?.usd ?? null;
  } catch (e) {
    console.error(`[cmc] quotes error for ${slug}:`, e);
    return hit?.usd ?? null;
  }
}

/** USD price for an arbitrary CMC-listed token, by slug. Null when unlisted. */
// Only slugs the wallet actually prices may hit CoinMarketCap on our key.
function allowedSlugs(): Set<string> {
  const s = new Set<string>([CMC_SLUG]);
  for (const f of Object.values(TOKEN_PRICE_FEEDS)) if (f.type === "cmc") s.add(f.slug);
  return s;
}

export const getTokenUsdPrice = createServerFn({ method: "GET" })
  .inputValidator((data) => {
    const slug = (data as { slug?: unknown })?.slug;
    if (typeof slug !== "string" || !/^[a-z0-9-]{1,64}$/.test(slug)) {
      throw new Error("invalid slug");
    }
    return { slug };
  })
  .handler(async ({ data }): Promise<number | null> =>
    allowedSlugs().has(data.slug) ? fetchCmcUsd(data.slug) : null,
  );

export const getTxcPrice = createServerFn({ method: "GET" }).handler(
  async (): Promise<PriceSnapshot | null> => {
    if (cached && Date.now() - cached.at < TTL_MS) return cached.data;
    const key = process.env.CMC_API_KEY;
    if (!key) return null;
    try {
      const res = await fetch(
        `https://pro-api.coinmarketcap.com/v2/cryptocurrency/quotes/latest?slug=${CMC_SLUG}&convert=USD`,
        { headers: { "X-CMC_PRO_API_KEY": key, Accept: "application/json" } },
      );
      if (!res.ok) {
        console.error(`[cmc] quotes failed: HTTP ${res.status}`);
        return cached?.data ?? null;
      }
      const j = (await res.json()) as {
        data?: Record<string, { quote?: { USD?: { price?: number } } }>;
      };
      const first = j.data ? Object.values(j.data)[0] : undefined;
      const usd = first?.quote?.USD?.price;
      if (typeof usd !== "number" || !isFinite(usd) || usd <= 0) {
        return cached?.data ?? null;
      }
      const data: PriceSnapshot = { time: Math.floor(Date.now() / 1000), USD: usd };
      cached = { at: Date.now(), data };
      return data;
    } catch (e) {
      console.error("[cmc] quotes error:", e);
      return cached?.data ?? null;
    }
  },
);
