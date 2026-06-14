// Background cache sync for Omni Layer transactions.
// Scans a window of blocks per tick (forward → tip, backward → genesis) and
// upserts every Omni tx into public.omni_txs. The UI calls omniSyncTick on
// a timer; omniGetSyncState powers the progress indicator.
//
// All writes happen via supabaseAdmin (bypasses RLS). Browser code only
// ever reads from omni_txs via the public RLS policy.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { supabaseAdmin } from "@/integrations/supabase/client.server";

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
  if (!text) throw new Error(`RPC ${method}: empty body (HTTP ${r.status})`);
  const j = JSON.parse(text) as { result?: T; error?: { message: string } | null };
  if (j.error) throw new Error(j.error.message);
  return j.result as T;
}

interface OmniRpcTx {
  txid: string;
  sendingaddress: string;
  referenceaddress?: string;
  ispending: boolean;
  confirmations: number;
  block?: number;
  blocktime?: number;
  type_int: number;
  type: string;
  propertyid?: number;
  amount?: string;
  divisible?: boolean;
  propertyname?: string;
  valid?: boolean;
}

interface OmniPropertyLite {
  propertyid: number;
  name?: string;
  creationtxid?: string;
}

type OmniTxRow = {
  txid: string;
  sending_address: string;
  reference_address: string | null;
  block: number | null;
  blocktime: number | null;
  type_int: number;
  type: string;
  propertyid: number | null;
  propertyname: string | null;
  divisible: boolean | null;
  amount: string | null;
  valid: boolean | null;
  ispending: boolean;
  confirmations: number;
  // typed as `unknown` so the generated Supabase Json type accepts it.
  raw: unknown;
  updated_at: string;
};

function toRow(tx: OmniRpcTx): OmniTxRow {
  return {
    txid: tx.txid,
    sending_address: tx.sendingaddress,
    reference_address: tx.referenceaddress ?? null,
    block: tx.block ?? null,
    blocktime: tx.blocktime ?? null,
    type_int: tx.type_int,
    type: tx.type,
    propertyid: tx.propertyid ?? null,
    propertyname: tx.propertyname ?? null,
    divisible: tx.divisible ?? null,
    amount: tx.amount ?? null,
    valid: tx.valid ?? null,
    ispending: !!tx.ispending,
    confirmations: tx.confirmations ?? 0,
    raw: tx as unknown,
    updated_at: new Date().toISOString(),
  };
}

export const omniSyncTick = createServerFn({ method: "POST" })
  .inputValidator(
    z.object({
      direction: z.enum(["forward", "backward"]),
      maxBlocks: z.number().int().min(1).max(10_000).optional(),
    }),
  )
  .handler(async ({ data }) => {
    if (!process.env.TXC_RPC_ADDRESS) {
      return {
        done: true,
        tip: 0,
        scanned: 0,
        inserted: 0,
        lowest: null as number | null,
        highest: null as number | null,
        error: "Omni RPC not configured",
      };
    }

    const maxBlocks = data.maxBlocks ?? 2_000;
    const WINDOW = 500;
    const CONCURRENCY = 16;

    try {
      const tip = await rpc<number>("getblockcount", []);
      const { data: stateRow } = await supabaseAdmin
        .from("omni_sync_state")
        .select("lowest_scanned,highest_scanned")
        .eq("id", 1)
        .single();
      const state = stateRow ?? { lowest_scanned: null, highest_scanned: null };

      let startBlock: number;
      let endBlock: number;

      if (data.direction === "forward") {
        const from = (state.highest_scanned ?? tip - 1) + 1;
        if (from > tip) {
          if (state.highest_scanned == null) {
            await supabaseAdmin
              .from("omni_sync_state")
              .update({
                highest_scanned: tip,
                lowest_scanned: state.lowest_scanned ?? tip + 1,
                updated_at: new Date().toISOString(),
              })
              .eq("id", 1);
          }
          return {
            done: true,
            tip,
            scanned: 0,
            inserted: 0,
            lowest: state.lowest_scanned,
            highest: tip,
          };
        }
        startBlock = from;
        endBlock = Math.min(tip, from + maxBlocks - 1);
      } else {
        const from = state.lowest_scanned;
        if (from == null || from <= 0) {
          return {
            done: true,
            tip,
            scanned: 0,
            inserted: 0,
            lowest: from ?? 0,
            highest: state.highest_scanned,
          };
        }
        endBlock = from - 1;
        startBlock = Math.max(0, endBlock - maxBlocks + 1);
      }

      let inserted = 0;
      for (let lo = startBlock; lo <= endBlock; lo += WINDOW) {
        const hi = Math.min(endBlock, lo + WINDOW - 1);
        let txids: string[] = [];
        try {
          txids = await rpc<string[]>("omni_listblockstransactions", [lo, hi]);
        } catch (e) {
          console.error(`[omni-sync] listblockstransactions(${lo},${hi})`, e);
          continue;
        }
        if (txids.length === 0) continue;
        const rows: ReturnType<typeof toRow>[] = [];
        for (let i = 0; i < txids.length; i += CONCURRENCY) {
          const slice = txids.slice(i, i + CONCURRENCY);
          const settled = await Promise.allSettled(
            slice.map((id) => rpc<OmniRpcTx>("omni_gettransaction", [id])),
          );
          for (const r of settled) {
            if (r.status === "fulfilled") rows.push(toRow(r.value));
          }
        }
        if (rows.length > 0) {
          const { error: upErr } = await supabaseAdmin
            .from("omni_txs")
            .upsert(rows as never, { onConflict: "txid" });
          if (upErr) console.error("[omni-sync] upsert", upErr);
          else inserted += rows.length;
        }
      }

      // Advance cursor.
      const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
      if (data.direction === "forward") {
        patch.highest_scanned = endBlock;
        if (state.lowest_scanned == null || startBlock < state.lowest_scanned) {
          patch.lowest_scanned = startBlock;
        }
      } else {
        patch.lowest_scanned = startBlock;
      }
      await supabaseAdmin.from("omni_sync_state").update(patch as never).eq("id", 1);

      // Safety net: always upsert each property's creation tx — some Omni
      // forks don't surface creation txs via omni_listblockstransactions.
      if (data.direction === "forward") {
        try {
          const props = await rpc<OmniPropertyLite[]>("omni_listproperties", []);
          const creationTxids = props
            .map((p) => p.creationtxid)
            .filter((t): t is string => typeof t === "string" && t.length > 0);
          const createRows: ReturnType<typeof toRow>[] = [];
          for (let i = 0; i < creationTxids.length; i += CONCURRENCY) {
            const slice = creationTxids.slice(i, i + CONCURRENCY);
            const settled = await Promise.allSettled(
              slice.map((id) => rpc<OmniRpcTx>("omni_gettransaction", [id])),
            );
            for (const r of settled) {
              if (r.status === "fulfilled") createRows.push(toRow(r.value));
            }
          }
          if (createRows.length > 0) {
            const { error: cErr } = await supabaseAdmin
              .from("omni_txs")
              .upsert(createRows as never, { onConflict: "txid" });
            if (cErr) console.error("[omni-sync] creation upsert", cErr);
            else inserted += createRows.length;
          }
        } catch (e) {
          console.error("[omni-sync] sync creations failed", e);
        }
      }

      const newLowest =
        data.direction === "backward" ? startBlock : state.lowest_scanned ?? startBlock;
      const newHighest =
        data.direction === "forward" ? endBlock : state.highest_scanned ?? endBlock;
      const done = data.direction === "forward" ? endBlock >= tip : startBlock <= 0;

      return {
        done,
        tip,
        scanned: endBlock - startBlock + 1,
        inserted,
        lowest: newLowest,
        highest: newHighest,
        error: null as string | null,
      };
    } catch (e) {
      console.error("[omni-sync] tick failed", e);
      return {
        done: false,
        tip: 0,
        scanned: 0,
        inserted: 0,
        lowest: null as number | null,
        highest: null as number | null,
        error: (e as Error).message,
      };
    }
  });

export const omniGetSyncState = createServerFn({ method: "GET" }).handler(async () => {
  const { data } = await supabaseAdmin
    .from("omni_sync_state")
    .select("lowest_scanned,highest_scanned,updated_at")
    .eq("id", 1)
    .single();
  return data ?? { lowest_scanned: null, highest_scanned: null, updated_at: null };
});
