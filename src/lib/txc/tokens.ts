// Token visibility model + property metadata cache.
// Pure client-side helpers; the RPC calls live in src/lib/omni.functions.ts.
import { formatOmniAmount, toOmniUnits } from "./omni";
import { omniGetProperty, type OmniProperty } from "@/lib/omni.functions";

const STORAGE_KEY = "txc.token.visibility";

// Built-in allowlist of "real" property IDs that always show in Curated mode.
// Extend as you bless new tokens. (TXC native is implicit — it's not an Omni property.)
// #39 = TSD (TEXIT Stable Dollar).
export const BUILTIN_ALLOWLIST: number[] = [39];

export interface TokenVisibility {
  /** Property IDs that show up in Curated mode even if you don't own them. */
  allowlist: number[];
  /** Per-account explicit hides — overrides everything else. address → propertyIds */
  hiddenPerAccount: Record<string, number[]>;
}

function emptyVisibility(): TokenVisibility {
  return { allowlist: [...BUILTIN_ALLOWLIST], hiddenPerAccount: {} };
}

export function loadVisibility(): TokenVisibility {
  if (typeof window === "undefined") return emptyVisibility();
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return emptyVisibility();
    const parsed = JSON.parse(raw) as Partial<TokenVisibility>;
    const stored = Array.isArray(parsed.allowlist) ? parsed.allowlist.filter((n) => Number.isInteger(n)) : [];
    // Always union in the built-in allowlist so newly blessed tokens appear
    // for users who already have a saved list from before the token existed.
    return {
      allowlist: [...new Set([...BUILTIN_ALLOWLIST, ...stored])],
      hiddenPerAccount: parsed.hiddenPerAccount && typeof parsed.hiddenPerAccount === "object"
        ? parsed.hiddenPerAccount as Record<string, number[]>
        : {},
    };
  } catch {
    return emptyVisibility();
  }
}

export function saveVisibility(v: TokenVisibility): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(v));
  } catch {
    /* quota or disabled storage — non-fatal */
  }
}

export function isHidden(v: TokenVisibility, address: string, propertyId: number): boolean {
  return (v.hiddenPerAccount[address] ?? []).includes(propertyId);
}

export function setHidden(
  v: TokenVisibility,
  address: string,
  propertyId: number,
  hidden: boolean,
): TokenVisibility {
  const current = new Set(v.hiddenPerAccount[address] ?? []);
  if (hidden) current.add(propertyId);
  else current.delete(propertyId);
  return {
    ...v,
    hiddenPerAccount: {
      ...v.hiddenPerAccount,
      [address]: [...current],
    },
  };
}

export function addToAllowlist(v: TokenVisibility, propertyId: number): TokenVisibility {
  if (v.allowlist.includes(propertyId)) return v;
  return { ...v, allowlist: [...v.allowlist, propertyId] };
}

export function removeFromAllowlist(v: TokenVisibility, propertyId: number): TokenVisibility {
  return { ...v, allowlist: v.allowlist.filter((id) => id !== propertyId) };
}

// ---------- property metadata cache ----------

const propertyCache = new Map<number, OmniProperty>();
const inflight = new Map<number, Promise<{ property: OmniProperty | null; error: string | null }>>();

export async function lookupProperty(
  propertyId: number,
): Promise<{ property: OmniProperty | null; error: string | null }> {
  const cached = propertyCache.get(propertyId);
  if (cached) return { property: cached, error: null };
  const existing = inflight.get(propertyId);
  if (existing) return existing;
  const p = (async () => {
    try {
      const res = await omniGetProperty({ data: { propertyId } });
      if (res.data) {
        propertyCache.set(propertyId, res.data);
        return { property: res.data, error: null };
      }
      return { property: null, error: res.error ?? null };
    } catch (e) {
      return { property: null, error: e instanceof Error ? e.message : String(e) };
    } finally {
      inflight.delete(propertyId);
    }
  })();
  inflight.set(propertyId, p);
  return p;
}

export async function getProperty(propertyId: number): Promise<OmniProperty | null> {
  return (await lookupProperty(propertyId)).property;
}

export function getCachedProperty(propertyId: number): OmniProperty | null | undefined {
  return propertyCache.get(propertyId);
}

// ---------- token price feeds ----------

/**
 * How to price a token in USD, per property ID.
 * - fixed: a pegged token whose USD value is constant (e.g. a stablecoin).
 * - cmc:   look the token up on CoinMarketCap by slug.
 * Tokens not listed here have no known price — the UI shows no fiat value.
 */
export type TokenPriceFeed = { type: "fixed"; usd: number } | { type: "cmc"; slug: string };

export const TOKEN_PRICE_FEEDS: Record<number, TokenPriceFeed> = {
  // TSD (#39) — USD-pegged stable token.
  39: { type: "fixed", usd: 1 },
};

// ---------- display helpers ----------

/**
 * Omni Core returns divisible balances as decimal strings ("24221.32901500")
 * and indivisible ones as plain integers. Everything downstream expects raw
 * integer units, so normalize here. Without this, BigInt("24221.329…") throws
 * and the balance is silently dropped.
 */
export function omniBalanceToRawUnits(balance: string): bigint {
  const s = (balance ?? "").trim();
  if (!s) return 0n;
  try {
    if (s.includes(".")) return toOmniUnits(s, 8);
    return BigInt(s);
  } catch {
    return 0n;
  }
}

/** Same, but returns the raw-unit string used by DisplayBalance.raw. */
export function omniBalanceToRaw(balance: string): string {
  return omniBalanceToRawUnits(balance).toString();
}

export interface DisplayBalance {
  propertyId: number;
  raw: string;     // raw integer string from RPC
  reserved: string;
  property: OmniProperty | null;
}


export function formatTokenAmount(raw: string, property: OmniProperty | null): string {
  const divisible = property?.divisible ?? true;
  try {
    return formatOmniAmount(BigInt(raw), divisible);
  } catch {
    return raw;
  }
}

export function tokenLabel(property: OmniProperty | null, propertyId: number): string {
  return property?.name?.trim() || `Property #${propertyId}`;
}

export function isIssuerOf(property: OmniProperty | null, address: string): boolean {
  return !!property && property.issuer === address;
}

export function canMintBurn(property: OmniProperty | null, address: string): boolean {
  return !!property && property.managedissuance === true && property.issuer === address;
}
