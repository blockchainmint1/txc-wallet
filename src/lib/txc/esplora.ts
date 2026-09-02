import { TXC_API_BASE } from "./network";

export interface AddressStats {
  funded_txo_count: number;
  funded_txo_sum: number;
  spent_txo_count: number;
  spent_txo_sum: number;
  tx_count: number;
}
export interface AddressInfo {
  address: string;
  chain_stats: AddressStats;
  mempool_stats: AddressStats;
}
export interface Utxo {
  txid: string;
  vout: number;
  value: number;
  status: { confirmed: boolean; block_height?: number; block_time?: number };
}
export interface TxVin {
  txid: string;
  vout: number;
  is_coinbase?: boolean;
  prevout?: { scriptpubkey_address?: string; value: number };
}

export const COINBASE_MATURITY = 100;
export interface TxVout {
  scriptpubkey: string;
  scriptpubkey_address?: string;
  scriptpubkey_type?: string;
  value: number;
}
export interface Tx {
  txid: string;
  version: number;
  locktime: number;
  vin: TxVin[];
  vout: TxVout[];
  fee: number;
  status: { confirmed: boolean; block_height?: number; block_time?: number };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Explorer reads are retried with jittered backoff. The public Esplora node
 * intermittently answers 429/502/504 or drops the connection; a single blip
 * used to surface as "Failed to load chain data" in the UI.
 */
async function get<T>(path: string, attempts = 4): Promise<T> {
  let lastError: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(`${TXC_API_BASE}${path}`, {
        signal: typeof AbortSignal !== "undefined" && "timeout" in AbortSignal
          ? AbortSignal.timeout(20_000)
          : undefined,
      });
      if (!res.ok) {
        const retryable = res.status === 429 || res.status >= 500;
        const err = new Error(`Esplora ${path} ${res.status}`);
        if (!retryable || i === attempts - 1) throw err;
        lastError = err;
      } else {
        const ct = res.headers.get("content-type") || "";
        return (ct.includes("application/json") ? res.json() : res.text()) as Promise<T>;
      }
    } catch (e) {
      lastError = e;
      if (i === attempts - 1) throw e;
    }
    await sleep(400 * 2 ** i + Math.random() * 250);
  }
  throw lastError instanceof Error ? lastError : new Error(`Esplora ${path} failed`);
}

// Per-session cache: coinbase-ness of a tx never changes.
const coinbaseCache = new Map<string, boolean>();

export const esplora = {
  tipHeight: () => get<number>("/blocks/tip/height"),
  feeRates: () =>
    get<Record<string, number>>("/v1/fees/recommended").catch(() => ({
      fastestFee: 5,
      halfHourFee: 3,
      hourFee: 2,
      economyFee: 1,
      minimumFee: 1,
    })),
  addressInfo: (a: string) => get<AddressInfo>(`/address/${a}`),
  addressUtxos: (a: string) => get<Utxo[]>(`/address/${a}/utxo`),
  async addressUtxosResolved(a: string): Promise<Utxo[]> {
    const direct = await get<Utxo[]>(`/address/${a}/utxo`);
    const directConfirmed = direct
      .filter((u) => u.status.confirmed)
      .reduce((sum, u) => sum + u.value, 0);
    const confirmedBalance = await get<AddressInfo>(`/address/${a}`)
      .then((info) => addressBalanceSats(info).confirmed)
      .catch(() => directConfirmed);

    if (directConfirmed >= confirmedBalance) return direct;

    const txs = await get<Tx[]>(`/address/${a}/txs`).catch(() => []);
    if (txs.length === 0) return direct;

    const byOutpoint = new Map<string, Utxo>();
    const spent = new Set<string>();
    for (const u of direct) byOutpoint.set(`${u.txid}:${u.vout}`, u);
    for (const tx of txs) {
      for (const vin of tx.vin) {
        if (vin.prevout?.scriptpubkey_address === a) spent.add(`${vin.txid}:${vin.vout}`);
      }
    }
    for (const key of spent) byOutpoint.delete(key);
    for (const tx of txs) {
      if (!tx.status.confirmed) continue;
      tx.vout.forEach((vout, index) => {
        const key = `${tx.txid}:${index}`;
        if (vout.scriptpubkey_address === a && !spent.has(key)) {
          byOutpoint.set(key, {
            txid: tx.txid,
            vout: index,
            value: vout.value,
            status: tx.status,
          });
        }
      });
    }
    return [...byOutpoint.values()].sort((left, right) => right.value - left.value);
  },
  addressTxs: (a: string) => get<Tx[]>(`/address/${a}/txs`),
  tx: (txid: string) => get<Tx>(`/tx/${txid}`),
  txHex: (txid: string) => get<string>(`/tx/${txid}/hex`),
  async isCoinbase(txid: string): Promise<boolean> {
    const hit = coinbaseCache.get(txid);
    if (hit !== undefined) return hit;
    try {
      const tx = await get<Tx>(`/tx/${txid}`);
      const cb = !!(tx.vin[0]?.is_coinbase) ||
        (tx.vin.length === 1 && /^0{64}$/.test(tx.vin[0]?.txid ?? ""));
      coinbaseCache.set(txid, cb);
      return cb;
    } catch {
      return false;
    }
  },
  async broadcast(rawHex: string): Promise<string> {
    const res = await fetch(`${TXC_API_BASE}/tx`, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: rawHex,
    });
    const text = await res.text();
    if (!res.ok) throw new Error(text || `Broadcast failed (${res.status})`);
    return text.trim();
  },
};

/**
 * Partition confirmed UTXOs into (mature, immature) given the current tip.
 * Immature = coinbase output with depth < COINBASE_MATURITY (100).
 * Non-confirmed UTXOs are skipped entirely (returned in neither bucket).
 */
export async function partitionMatureUtxos(
  utxos: Utxo[],
  tipHeight: number,
): Promise<{ mature: Utxo[]; immature: { utxo: Utxo; blocksLeft: number }[] }> {
  const mature: Utxo[] = [];
  const immature: { utxo: Utxo; blocksLeft: number }[] = [];
  for (const u of utxos) {
    if (!u.status.confirmed || u.status.block_height === undefined) continue;
    const depth = tipHeight - u.status.block_height + 1;
    if (depth >= COINBASE_MATURITY) {
      mature.push(u);
      continue;
    }
    // Only fetch parent tx for shallow UTXOs (cheap optimization).
    const cb = await esplora.isCoinbase(u.txid);
    if (cb) {
      immature.push({ utxo: u, blocksLeft: COINBASE_MATURITY - depth });
    } else {
      mature.push(u);
    }
  }
  return { mature, immature };
}

export function addressBalanceSats(info: AddressInfo): {
  confirmed: number;
  unconfirmed: number;
  total: number;
} {
  const confirmed =
    info.chain_stats.funded_txo_sum - info.chain_stats.spent_txo_sum;
  const unconfirmed =
    info.mempool_stats.funded_txo_sum - info.mempool_stats.spent_txo_sum;
  return { confirmed, unconfirmed, total: confirmed + unconfirmed };
}
