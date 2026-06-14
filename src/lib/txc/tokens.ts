// Token visibility model + property metadata cache.
// Pure client-side helpers; the RPC calls live in src/lib/omni.functions.ts.
import { formatOmniAmount } from "./omni";
import { omniGetProperty, type OmniProperty } from "@/lib/omni.functions";

const STORAGE_KEY = "txc.token.visibility";

// Built-in allowlist of "real" property IDs that always show in Curated mode.
// Extend as you bless new tokens. (TXC native is implicit — it's not an Omni property.)
export const BUILTIN_ALLOWLIST: number[] = [];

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
    return {
      allowlist: Array.isArray(parsed.allowlist) ? parsed.allowlist.filter((n) => Number.isInteger(n)) : [...BUILTIN_ALLOWLIST],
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

const propertyCache = new Map<number, OmniProperty | null>();
const inflight = new Map<number, Promise<OmniProperty | null>>();

export async function getProperty(propertyId: number): Promise<OmniProperty | null> {
  if (propertyCache.has(propertyId)) return propertyCache.get(propertyId) ?? null;
  const existing = inflight.get(propertyId);
  if (existing) return existing;
  const p = (async () => {
    try {
      const res = await omniGetProperty({ data: { propertyId } });
      const value = res.data ?? null;
      propertyCache.set(propertyId, value);
      return value;
    } catch {
      propertyCache.set(propertyId, null);
      return null;
    } finally {
      inflight.delete(propertyId);
    }
  })();
  inflight.set(propertyId, p);
  return p;
}

export function getCachedProperty(propertyId: number): OmniProperty | null | undefined {
  return propertyCache.get(propertyId);
}

// ---------- display helpers ----------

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
