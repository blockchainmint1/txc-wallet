// Batched balance fetch — one server roundtrip for N addresses. Looped
// server-side so each address still hits one RPC, but the client only pays
// for one HTTP roundtrip. Returns a map keyed by address.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { OmniBalanceRow } from "./omni.functions";

const addressSchema = z
  .string()
  .trim()
  .min(20)
  .max(120)
  .regex(/^([1-9A-HJ-NP-Za-km-z]{26,90}|(?:tb|bc|txc|tx)1[ac-hj-np-z02-9]{6,90})$/i);

async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  const url = process.env.TXC_RPC_ADDRESS;
  const user = process.env.TXC_RPC_USER;
  const pass = process.env.TXC_RPC_PASSWORD;
  if (!url) throw new Error("TXC_RPC_ADDRESS not configured");
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (user && pass) headers.Authorization = "Basic " + btoa(`${user}:${pass}`);
  const r = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "1.0", id: "txc-wallet", method, params }),
  });
  const text = await r.text();
  if (!text) throw new Error(`RPC ${method}: HTTP ${r.status}`);
  const j = JSON.parse(text) as { result?: T; error?: { message: string } | null };
  if (j.error) throw new Error(j.error.message);
  return j.result as T;
}

export const omniGetAllBalancesBatch = createServerFn({ method: "POST" })
  .inputValidator(
    z.object({
      addresses: z.array(addressSchema).min(1).max(50),
    }),
  )
  .handler(async ({ data }) => {
    if (!process.env.TXC_RPC_ADDRESS) {
      return {
        data: {} as Record<string, OmniBalanceRow[]>,
        error: "Omni RPC not configured" as string | null,
      };
    }
    const out: Record<string, OmniBalanceRow[]> = {};
    // Tight concurrency: most nodes happily handle 8 inflight RPCs.
    const CONCURRENCY = 8;
    for (let i = 0; i < data.addresses.length; i += CONCURRENCY) {
      const slice = data.addresses.slice(i, i + CONCURRENCY);
      const settled = await Promise.allSettled(
        slice.map((a) => rpc<OmniBalanceRow[]>("omni_getallbalancesforaddress", [a])),
      );
      slice.forEach((addr, idx) => {
        const r = settled[idx];
        out[addr] = r.status === "fulfilled" ? r.value : [];
      });
    }
    return { data: out, error: null as string | null };
  });
