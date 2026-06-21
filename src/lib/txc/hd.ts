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
}

export const DEFAULT_GAP_LIMIT = 20;

async function probe(mnemonic: string, type: AddressType, branch: HdBranch, index: number): Promise<HdAddressInfo | null> {
  const address = await deriveHdAddressAt(mnemonic, type, branch, index);
  try {
    const info = await esplora.addressInfo(address);
    const txCount = info.chain_stats.tx_count + info.mempool_stats.tx_count;
    const { confirmed, unconfirmed } = addressBalanceSats(info);
    return { branch, index, address, txCount, confirmedSats: confirmed, unconfirmedSats: unconfirmed };
  } catch {
    // Treat fetch failures as "unknown but assume empty" — the scan will retry next time.
    return { branch, index, address, txCount: 0, confirmedSats: 0, unconfirmedSats: 0 };
  }
}

async function walkBranch(
  mnemonic: string,
  type: AddressType,
  branch: HdBranch,
  gapLimit: number,
  onProgress?: (scanned: number) => void,
): Promise<HdAddressInfo[]> {
  const found: HdAddressInfo[] = [];
  let consecutiveEmpty = 0;
  let i = 0;
  // Hard upper bound so a misconfigured explorer can't loop forever.
  const HARD_CAP = 1000;
  while (consecutiveEmpty < gapLimit && i < HARD_CAP) {
    const info = await probe(mnemonic, type, branch, i);
    if (info) found.push(info);
    if (info && info.txCount > 0) {
      consecutiveEmpty = 0;
    } else {
      consecutiveEmpty++;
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
  return found.slice(0, lastUsed + 1);
}

export async function discoverHd(
  mnemonic: string,
  type: AddressType,
  opts: { gapLimit?: number; onProgress?: (scanned: number, branch: HdBranch) => void } = {},
): Promise<HdDiscoveryResult> {
  const gapLimit = opts.gapLimit ?? DEFAULT_GAP_LIMIT;
  const external = await walkBranch(mnemonic, type, 0, gapLimit, (n) => opts.onProgress?.(n, 0));
  const internal = await walkBranch(mnemonic, type, 1, gapLimit, (n) => opts.onProgress?.(n, 1));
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
  };
}
