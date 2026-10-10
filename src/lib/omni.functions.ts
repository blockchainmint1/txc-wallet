// Omni Core RPC proxy. Server-only — credentials live in process.env and
// never reach the browser. When TXC_RPC_ADDRESS is unset every endpoint
// returns { data, error: "Omni RPC not configured" } so the UI degrades
// gracefully instead of crashing.
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

// Loose TXC address validator (legacy base58 + bech32) used to constrain
// proxy inputs against random abuse.
const addressSchema = z
  .string()
  .trim()
  .min(20)
  .max(120)
  .regex(/^([1-9A-HJ-NP-Za-km-z]{26,90}|(?:tb|bc|txc|tx)1[ac-hj-np-z02-9]{6,90})$/i, {
    message: "Invalid address",
  });

const txidSchema = z.string().regex(/^[0-9a-fA-F]{64}$/, "Invalid txid");

function safeError(method: string, e: unknown): string {
  console.error(`[omni-rpc] ${method} failed:`, e);
  return "Omni RPC unavailable";
}

function rpcConfigured(): boolean {
  return !!process.env.TXC_RPC_ADDRESS;
}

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
  if (!text) throw new Error(`RPC ${method}: HTTP ${r.status} ${r.statusText} (empty body)`);
  let j: { result?: T; error?: { message: string } | null };
  try {
    j = JSON.parse(text);
  } catch {
    throw new Error(`RPC ${method}: non-JSON response — ${text.slice(0, 200)}`);
  }
  if (j.error) throw new Error(j.error.message);
  return j.result as T;
}

export interface OmniProperty {
  propertyid: number;
  name: string;
  category?: string;
  subcategory?: string;
  data?: string;
  url?: string;
  divisible?: boolean;
  issuer?: string;
  creationtxid?: string;
  fixedissuance?: boolean;
  managedissuance?: boolean;
  totaltokens?: string;
}

export interface OmniBalanceRow {
  propertyid: number;
  balance: string;
  reserved: string;
  name?: string;
}

export interface OmniRpcTx {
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
  invalidreason?: string;
}

const RPC_NOT_CONFIGURED = "Omni RPC not configured";

export const omniIsConfigured = createServerFn({ method: "GET" }).handler(async () => ({
  configured: rpcConfigured(),
}));

export const omniListProperties = createServerFn({ method: "GET" }).handler(async () => {
  if (!rpcConfigured()) return { data: [] as OmniProperty[], error: RPC_NOT_CONFIGURED };
  try {
    return { data: await rpc<OmniProperty[]>("omni_listproperties", []), error: null };
  } catch (e) {
    return { data: [] as OmniProperty[], error: safeError("omni_listproperties", e) };
  }
});

export const omniGetProperty = createServerFn({ method: "POST" })
  .inputValidator(z.object({ propertyId: z.number().int().nonnegative() }))
  .handler(async ({ data }) => {
    if (!rpcConfigured()) return { data: null as OmniProperty | null, error: RPC_NOT_CONFIGURED };
    try {
      return {
        data: await rpc<OmniProperty>("omni_getproperty", [data.propertyId]),
        error: null,
      };
    } catch (e) {
      return { data: null as OmniProperty | null, error: safeError("omni_getproperty", e) };
    }
  });

export const omniGetAllBalances = createServerFn({ method: "POST" })
  .inputValidator(z.object({ address: addressSchema }))
  .handler(async ({ data }) => {
    if (!rpcConfigured()) return { data: [] as OmniBalanceRow[], error: RPC_NOT_CONFIGURED };
    try {
      return {
        data: await rpc<OmniBalanceRow[]>("omni_getallbalancesforaddress", [data.address]),
        error: null,
      };
    } catch (e) {
      // Omni Core replies "Address not found" for any address that has never
      // appeared in an Omni transaction — that's just a zero balance, not a
      // failure. Surface real errors only.
      const msg = e instanceof Error ? e.message : String(e);
      if (/address not found/i.test(msg)) {
        return { data: [] as OmniBalanceRow[], error: null };
      }
      return { data: [] as OmniBalanceRow[], error: safeError("omni_getallbalancesforaddress", e) };
    }
  });

export const omniGetBalance = createServerFn({ method: "POST" })
  .inputValidator(
    z.object({ address: addressSchema, propertyId: z.number().int().nonnegative() }),
  )
  .handler(async ({ data }) => {
    if (!rpcConfigured()) {
      return { data: null as { balance: string; reserved: string } | null, error: RPC_NOT_CONFIGURED };
    }
    try {
      return {
        data: await rpc<{ balance: string; reserved: string }>("omni_getbalance", [
          data.address,
          data.propertyId,
        ]),
        error: null,
      };
    } catch (e) {
      return { data: null, error: safeError("omni_getbalance", e) };
    }
  });

export const omniListPendingTransactions = createServerFn({ method: "POST" })
  .inputValidator(z.object({ address: addressSchema }))
  .handler(async ({ data }) => {
    if (!rpcConfigured()) return { data: [] as OmniRpcTx[], error: RPC_NOT_CONFIGURED };
    try {
      return {
        data: await rpc<OmniRpcTx[]>("omni_listpendingtransactions", [data.address]),
        error: null,
      };
    } catch (e) {
      return { data: [] as OmniRpcTx[], error: safeError("omni_listpendingtransactions", e) };
    }
  });

export const omniGetTransaction = createServerFn({ method: "POST" })
  .inputValidator(z.object({ txid: txidSchema }))
  .handler(async ({ data }) => {
    if (!rpcConfigured()) return { data: null as OmniRpcTx | null, error: RPC_NOT_CONFIGURED };
    try {
      return { data: await rpc<OmniRpcTx>("omni_gettransaction", [data.txid]), error: null };
    } catch (e) {
      return { data: null as OmniRpcTx | null, error: safeError("omni_gettransaction", e) };
    }
  });

// Live block scan — fallback for when the cache hasn't seen our address yet.
// We can't use omni_listtransactions because it only returns txs for addresses
// imported into the node's wallet, which never happens in a web wallet.
export const omniListTransactions = createServerFn({ method: "POST" })
  .inputValidator(
    z.object({
      address: addressSchema,
      fromBlock: z.number().int().min(0).max(100_000_000).optional(),
      maxBlocks: z.number().int().min(1).max(20_000).optional(),
      maxResults: z.number().int().min(1).max(200).optional(),
    }),
  )
  .handler(async ({ data }) => {
    if (!rpcConfigured()) {
      return { data: [] as OmniRpcTx[], nextBlock: null as number | null, error: RPC_NOT_CONFIGURED };
    }
    try {
      const tip = data.fromBlock ?? (await rpc<number>("getblockcount", []));
      const budget = data.maxBlocks ?? 2_000;
      const maxResults = data.maxResults ?? 50;
      const WINDOW = 500;
      const CONCURRENCY = 8;
      const scanFloor = Math.max(0, tip - budget + 1);
      const results: OmniRpcTx[] = [];
      let cursor = tip;
      while (cursor >= scanFloor && results.length < maxResults) {
        const start = Math.max(scanFloor, cursor - WINDOW + 1);
        let txids: string[] = [];
        try {
          txids = await rpc<string[]>("omni_listblockstransactions", [start, cursor]);
        } catch (e) {
          console.error(`[omni-rpc] omni_listblockstransactions(${start},${cursor})`, e);
          break;
        }
        for (let i = 0; i < txids.length && results.length < maxResults; i += CONCURRENCY) {
          const slice = txids.slice(i, i + CONCURRENCY);
          const settled = await Promise.allSettled(
            slice.map((id) => rpc<OmniRpcTx>("omni_gettransaction", [id])),
          );
          for (const r of settled) {
            if (r.status !== "fulfilled") continue;
            const tx = r.value;
            if (tx.sendingaddress === data.address || tx.referenceaddress === data.address) {
              results.push(tx);
            }
          }
        }
        cursor = start - 1;
      }
      results.sort((a, b) => (b.block ?? 0) - (a.block ?? 0));
      return {
        data: results,
        nextBlock: cursor >= 0 ? cursor : null,
        error: null as string | null,
      };
    } catch (e) {
      return {
        data: [] as OmniRpcTx[],
        nextBlock: null as number | null,
        error: safeError("omni_listblockstransactions", e),
      };
    }
  });
