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

// ─────────────────── multi-path (foreign wallet) discovery ───────────────────
//
// The same seed is often used in other wallets that derive under a different
// coin type, purpose, or account index. Funds sitting on those paths are
// invisible to a scan that only walks our own base path. This pass probes a
// list of common account bases with a cheap 3-address peek, then does a full
// gap-limit walk on any base that shows activity.

import { deriveHdAddressAtBase } from "./wallet";

export interface HdPathCandidate {
  base: string;            // account base, e.g. "m/44'/0'/0'"
  type: AddressType;       // address encoding to use for this base
  label: string;           // human description
}

const COIN_TYPES = [696969, 0, 2, 1];

function buildCandidates(): HdPathCandidate[] {
  const out: HdPathCandidate[] = [];
  for (const coin of COIN_TYPES) {
    for (const account of [0, 1, 2]) {
      out.push({
        base: `m/44'/${coin}'/${account}'`,
        type: "legacy",
        label: `BIP44 coin ${coin} account ${account}`,
      });
      out.push({
        base: `m/84'/${coin}'/${account}'`,
        type: "segwit",
        label: `BIP84 coin ${coin} account ${account}`,
      });
    }
  }
  // Electrum / older-style bases.
  out.push({ base: "m/0'", type: "legacy", label: "Electrum-style m/0'" });
  out.push({ base: "m", type: "legacy", label: "Bare m" });
  return out;
}

/** Our own native bases — already covered by discoverHd(), skip them here. */
const NATIVE_BASES = new Set(["m/44'/696969'/0'", "m/84'/696969'/0'"]);

export interface HdPathResult {
  candidate: HdPathCandidate;
  external: HdAddressInfo[];
  internal: HdAddressInfo[];
  externalHighIndex: number;
  internalHighIndex: number;
  totalConfirmedSats: number;
  totalUnconfirmedSats: number;
}

async function probeBase(
  mnemonic: string,
  cand: HdPathCandidate,
  branch: HdBranch,
  index: number,
): Promise<HdAddressInfo | null> {
  const address = await deriveHdAddressAtBase(mnemonic, cand.base, cand.type, branch, index);
  for (let attempt = 0; attempt < PROBE_ATTEMPTS; attempt++) {
    try {
      const info = await esplora.addressInfo(address);
      const txCount = info.chain_stats.tx_count + info.mempool_stats.tx_count;
      const { confirmed, unconfirmed } = addressBalanceSats(info);
      return { branch, index, address, txCount, confirmedSats: confirmed, unconfirmedSats: unconfirmed };
    } catch {
      if (attempt < PROBE_ATTEMPTS - 1) await sleep(250 * 2 ** attempt);
    }
  }
  return null;
}

async function walkBase(
  mnemonic: string,
  cand: HdPathCandidate,
  branch: HdBranch,
  gapLimit: number,
): Promise<HdAddressInfo[]> {
  const found: HdAddressInfo[] = [];
  let consecutiveEmpty = 0;
  let i = 0;
  while (consecutiveEmpty < gapLimit && i < 1000) {
    const info = await probeBase(mnemonic, cand, branch, i);
    if (info) {
      found.push(info);
      if (info.txCount > 0) consecutiveEmpty = 0;
      else consecutiveEmpty++;
    }
    i++;
  }
  let lastUsed = -1;
  for (let k = found.length - 1; k >= 0; k--) {
    if (found[k].txCount > 0) { lastUsed = k; break; }
  }
  return found.slice(0, lastUsed + 1);
}

/**
 * Peek at a handful of addresses on each candidate base; fully walk only the
 * ones that show on-chain activity. Returns only bases with real usage.
 */
export async function discoverForeignPaths(
  mnemonic: string,
  opts: {
    gapLimit?: number;
    peekDepth?: number;
    onProgress?: (done: number, total: number, label: string) => void;
  } = {},
): Promise<HdPathResult[]> {
  const gapLimit = opts.gapLimit ?? DEFAULT_GAP_LIMIT;
  const peekDepth = opts.peekDepth ?? 3;
  const candidates = buildCandidates().filter((c) => !NATIVE_BASES.has(c.base));
  const results: HdPathResult[] = [];

  for (const [n, cand] of candidates.entries()) {
    opts.onProgress?.(n, candidates.length, cand.label);
    let active = false;
    outer: for (const branch of [0, 1] as HdBranch[]) {
      for (let i = 0; i < peekDepth; i++) {
        const info = await probeBase(mnemonic, cand, branch, i);
        if (info && info.txCount > 0) { active = true; break outer; }
      }
    }
    if (!active) continue;

    const external = await walkBase(mnemonic, cand, 0, gapLimit);
    const internal = await walkBase(mnemonic, cand, 1, gapLimit);
    if (external.length === 0 && internal.length === 0) continue;
    results.push({
      candidate: cand,
      external,
      internal,
      externalHighIndex: external.reduce((m, a) => (a.txCount > 0 ? Math.max(m, a.index) : m), -1),
      internalHighIndex: internal.reduce((m, a) => (a.txCount > 0 ? Math.max(m, a.index) : m), -1),
      totalConfirmedSats:
        external.reduce((s, a) => s + a.confirmedSats, 0) + internal.reduce((s, a) => s + a.confirmedSats, 0),
      totalUnconfirmedSats:
        external.reduce((s, a) => s + a.unconfirmedSats, 0) + internal.reduce((s, a) => s + a.unconfirmedSats, 0),
    });
  }
  return results;
}
