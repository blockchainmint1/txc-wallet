// Cold Storage Coins registry lookup.
//
// A physical coin's sticker carries a QR of the public key plus a printed
// 6-character Asset ID (a slice of that key). The registry exposes a public
// verify endpoint; we proxy it server-side so the browser keeps talking only
// to this origin (CSP connect-src 'self').
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

const DEFAULT_REGISTRY = "https://project--6dec8e15-6f6b-4f30-81d8-76026aba9a06.lovable.app";

const Input = z.object({ key: z.string().trim().min(3).max(200) });

export interface ColdCoinLookup {
  authentic: boolean;
  address: string | null;
  assetId: string | null;
  chain: string | null;
  /** Human note for the UI, e.g. product name / denomination. */
  description: string | null;
  error?: string;
}

export const lookupColdCoin = createServerFn({ method: "POST" })
  .inputValidator((data: unknown) => Input.parse(data))
  .handler(async ({ data }): Promise<ColdCoinLookup> => {
    const base = (process.env["CSC_REGISTRY_URL"] || DEFAULT_REGISTRY).replace(/\/+$/, "");
    const empty: ColdCoinLookup = {
      authentic: false,
      address: null,
      assetId: null,
      chain: null,
      description: null,
    };
    try {
      const res = await fetch(`${base}/api/public/app/v1/coins/verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: data.key, includeBalance: false }),
      });
      const body = (await res.json().catch(() => null)) as
        | { ok?: boolean; authentic?: boolean; coin?: Record<string, unknown> | null }
        | null;
      if (!body || !body.authentic || !body.coin) return empty;
      const coin = body.coin;
      const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
      return {
        authentic: true,
        address: str(coin["publicKey"]),
        assetId: str(coin["assetId"]),
        chain: str(coin["blockchainCode"]),
        description:
          str(coin["productName"]) ?? str(coin["assetTypeName"]) ?? str(coin["denomination"]),
      };
    } catch {
      return { ...empty, error: "Could not reach the Cold Storage Coins registry" };
    }
  });
