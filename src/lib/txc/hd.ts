// HD address discovery (BIP44 gap-limit walk).
//
// Given a seed, find every address the wallet has ever used on both the
// external (/0/*) and internal (/1/*) branches by walking indices until we
// hit `gapLimit` consecutive unused addresses (BIP44 default = 20).
//
// "Used" = the explorer reports any chain or mempool activity for the address
// (tx_count > 0). We use addressInfo (cheap one-call summary) rather than
// addressTxs (full history) to keep the scan light.

import { esplora, addressBalanceSats } from "./esplora";
import { deriveHdAddressAt, type AddressType } from "./wallet";

export type HdBranch = 0 | 1; // 0 = external (receive), 1 = internal (change)

export interface HdAddressInfo {
  branch: HdBranch;
  index: number;
  address: string;
  txCount: number;
  confirmedSats: number;
  unconfirmedSats: number;
}

export interface HdDiscoveryResult {
  type: AddressType;
  external: HdAddressInfo[]; // /0/*
  internal: HdAddressInfo[]; // /1/*
  /** Highest used index on external branch, or -1 if none. */
  externalHighIndex: number;
  /** Highest used index on internal branch, or -1 if none. */
  internalHighIndex: number;
  /** Sum of confirmed sats across every discovered address. */
  totalConfirmedSats: number;
  /** Sum of unconfirmed sats across every discovered address. */
  totalUnconfirmedSats: number;
  /** Indices the explorer never answered for — results may be incomplete. */
  unresolved: { branch: HdBranch; index: number; address: string }[];
}

export const DEFAULT_GAP_LIMIT = 20;

const PROBE_ATTEMPTS = 4;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type ProbeResult =
  | { ok: true; info: HdAddressInfo }
  | { ok: false; address: string };

async function probe(
  mnemonic: string,
  type: AddressType,
  branch: HdBranch,
  index: number,
): Promise<ProbeResult> {
  const address = await deriveHdAddressAt(mnemonic, type, branch, index);
  // Retry with backoff: a transient explorer error (429/502/timeout) must never
  // be mistaken for "this address is unused" — that's how funded addresses get
  // skipped and balances come up short.
  for (let attempt = 0; attempt < PROBE_ATTEMPTS; attempt++) {
    try {
      const info = await esplora.addressInfo(address);
      const txCount = info.chain_stats.tx_count + info.mempool_stats.tx_count;
      const { confirmed, unconfirmed } = addressBalanceSats(info);
      return {
        ok: true,
        info: { branch, index, address, txCount, confirmedSats: confirmed, unconfirmedSats: unconfirmed },
      };
    } catch {
      if (attempt < PROBE_ATTEMPTS - 1) await sleep(250 * 2 ** attempt);
    }
  }
  return { ok: false, address };
}

async function walkBranch(
  mnemonic: string,
  type: AddressType,
  branch: HdBranch,
  gapLimit: number,
  onProgress?: (scanned: number) => void,
): Promise<{ found: HdAddressInfo[]; unresolved: { branch: HdBranch; index: number; address: string }[] }> {
  const found: HdAddressInfo[] = [];
  const unresolved: { branch: HdBranch; index: number; address: string }[] = [];
  let consecutiveEmpty = 0;
  let i = 0;
  // Hard upper bound so a misconfigured explorer can't loop forever.
  const HARD_CAP = 1000;
  while (consecutiveEmpty < gapLimit && i < HARD_CAP) {
    const res = await probe(mnemonic, type, branch, i);
    if (res.ok) {
      found.push(res.info);
      if (res.info.txCount > 0) consecutiveEmpty = 0;
      else consecutiveEmpty++;
    } else {
      // Unknown, not empty: keep walking without shrinking the gap window.
      unresolved.push({ branch, index: i, address: res.address });
    }
    i++;
    onProgress?.(i);
  }
  // Trim the trailing empty tail — only return addresses up to and including the highest used one.
  // (Caller can still derive fresh unused addresses on demand.)
  let lastUsed = -1;
  for (let k = found.length - 1; k >= 0; k--) {
    if (found[k].txCount > 0) { lastUsed = k; break; }
  }
  return { found: found.slice(0, lastUsed + 1), unresolved };
}


export async function discoverHd(
  mnemonic: string,
  type: AddressType,
  opts: { gapLimit?: number; onProgress?: (scanned: number, branch: HdBranch) => void } = {},
): Promise<HdDiscoveryResult> {
  const gapLimit = opts.gapLimit ?? DEFAULT_GAP_LIMIT;
  const ext = await walkBranch(mnemonic, type, 0, gapLimit, (n) => opts.onProgress?.(n, 0));
  const int = await walkBranch(mnemonic, type, 1, gapLimit, (n) => opts.onProgress?.(n, 1));
  const external = ext.found;
  const internal = int.found;
  const externalHighIndex = external.reduce((m, a) => (a.txCount > 0 ? Math.max(m, a.index) : m), -1);
  const internalHighIndex = internal.reduce((m, a) => (a.txCount > 0 ? Math.max(m, a.index) : m), -1);
  const totalConfirmedSats =
    external.reduce((s, a) => s + a.confirmedSats, 0) +
    internal.reduce((s, a) => s + a.confirmedSats, 0);
  const totalUnconfirmedSats =
    external.reduce((s, a) => s + a.unconfirmedSats, 0) +
    internal.reduce((s, a) => s + a.unconfirmedSats, 0);
  return {
    type,
    external,
    internal,
    externalHighIndex,
    internalHighIndex,
    totalConfirmedSats,
    totalUnconfirmedSats,
    unresolved: [...ext.unresolved, ...int.unresolved],
  };
}
