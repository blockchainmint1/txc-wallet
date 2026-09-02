// TXC fiat price via CoinMarketCap. Server-only — CMC_API_KEY lives in
// process.env and never reaches the browser.
import { createServerFn } from "@tanstack/react-start";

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
