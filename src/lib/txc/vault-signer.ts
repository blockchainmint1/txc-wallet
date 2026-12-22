// HME Vault offline signing (watch-only pairing + unsigned PSBT handoff).
// Protocol per HME Vault docs/offline-signing-handoff.md:
//  - Pairing QR: {"hmvault":1,"fp":"<8hex>","txc":{"44":"xpub…","84":"xpub…"}}
//    (account keys at m/<purpose>'/696969'/0', standard xpub version bytes)
//  - We send an unsigned BIP-174 PSBT (base64) with bip32Derivation on every
//    input and on change; legacy inputs carry full nonWitnessUtxo.
//  - Long payloads are framed HMQR2:<tag>:<n>/<total>:<chunk> (600 chars).
//  - Vault returns raw signed tx hex (no 0x) which we broadcast.
// Only public keys are stored here — no private keys ever.
import { TXC_COIN_TYPE, TXC_NETWORK } from "./network";
import { checkedParent } from "./wallet";

const KEY = "txc-wallet-hmvault-v1";
export const GAP = 10;

export type VaultPurpose = "44" | "84";
export interface VaultPairing {
  fp: string;
  xpubs: Partial<Record<VaultPurpose, string>>;
  label: string;
  pairedAt: number;
}
export interface VaultAddress {
  purpose: VaultPurpose;
  branch: 0 | 1;
  index: number;
  address: string;
  pubkey: Uint8Array;
  path: string;
  used: boolean;
}

export function parsePairing(text: string): VaultPairing {
  let j: unknown;
  try {
    j = JSON.parse(text);
  } catch {
    throw new Error("That QR isn't a Vault pairing code.");
  }
  const o = j as { hmvault?: number; fp?: string; txc?: Record<string, string> };
  if (o?.hmvault !== 1 || typeof o.fp !== "string" || !/^[0-9a-f]{8}$/i.test(o.fp))
    throw new Error("That QR isn't a Vault pairing code.");
  const xpubs: VaultPairing["xpubs"] = {};
  for (const p of ["44", "84"] as const) {
    const x = o.txc?.[p];
    if (typeof x === "string" && /^xpub[1-9A-HJ-NP-Za-km-z]{100,112}$/.test(x)) xpubs[p] = x;
  }
  if (!xpubs["44"] && !xpubs["84"])
    throw new Error("This Vault code has no TEXITcoin keys. Update Vault and try again.");
  return { fp: o.fp.toLowerCase(), xpubs, label: "HME Vault", pairedAt: Date.now() };
}

export function loadPairings(): VaultPairing[] {
  if (typeof window === "undefined") return [];
  try {
    return JSON.parse(localStorage.getItem(KEY) || "[]") as VaultPairing[];
  } catch {
    return [];
  }
}
export function savePairing(p: VaultPairing) {
  const list = loadPairings().filter((x) => x.fp !== p.fp);
  list.push(p);
  localStorage.setItem(KEY, JSON.stringify(list));
}
export function removePairing(fp: string) {
  localStorage.setItem(KEY, JSON.stringify(loadPairings().filter((x) => x.fp !== fp)));
}

async function libs() {
  const [bitcoin, bip32Mod, ecc] = await Promise.all([
    import("bitcoinjs-lib"),
    import("bip32"),
    import("@bitcoinerlab/secp256k1"),
  ]);
  const eccLib = ((ecc as { default?: unknown }).default ?? ecc) as never;
  bitcoin.initEccLib(eccLib);
  return { bitcoin, BIP32: bip32Mod.BIP32Factory(eccLib) };
}

export async function deriveVaultAddress(
  p: VaultPairing,
  purpose: VaultPurpose,
  branch: 0 | 1,
  index: number,
): Promise<Omit<VaultAddress, "used">> {
  const { bitcoin, BIP32 } = await libs();
  const xpub = p.xpubs[purpose];
  if (!xpub) throw new Error("Missing key");
  const node = BIP32.fromBase58(xpub).derive(branch).derive(index);
  const pubkey = new Uint8Array(node.publicKey);
  const pay =
    purpose === "84"
      ? bitcoin.payments.p2wpkh({ pubkey, network: TXC_NETWORK })
      : bitcoin.payments.p2pkh({ pubkey, network: TXC_NETWORK });
  return {
    purpose,
    branch,
    index,
    address: pay.address!,
    pubkey,
    path: `m/${purpose}'/${TXC_COIN_TYPE}'/0'/${branch}/${index}`,
  };
}

/** Gap-limit discovery across both purposes and branches. */
export interface VaultScanProgress {
  /** Which chain we're on (1-based) and how many there are. */
  chain: number;
  chains: number;
  /** Human label for the current chain, e.g. "Legacy receive". */
  label: string;
  /** Addresses checked on the current chain. */
  checked: number;
  /** Used addresses found so far, all chains. */
  found: number;
  /** Consecutive empty addresses on the current chain (scan stops at GAP). */
  empty: number;
}

export async function discoverVault(
  p: VaultPairing,
  onProgress?: (prog: VaultScanProgress) => void,
): Promise<VaultAddress[]> {
  const { esplora } = await import("./esplora");
  const out: VaultAddress[] = [];
  const chains: { purpose: "44" | "84"; branch: 0 | 1; label: string }[] = [];
  for (const purpose of ["44", "84"] as const) {
    if (!p.xpubs[purpose]) continue;
    for (const branch of [0, 1] as const) {
      chains.push({
        purpose,
        branch,
        label: `${purpose === "44" ? "Legacy" : "SegWit"} ${branch === 0 ? "receive" : "change"}`,
      });
    }
  }
  for (let c = 0; c < chains.length; c++) {
    const { purpose, branch, label } = chains[c];
    let empty = 0;
    for (let i = 0; empty < GAP && i < 1000; i++) {
      const a = await deriveVaultAddress(p, purpose, branch, i);
      const info = await esplora.addressInfo(a.address);
      const used = info.chain_stats.tx_count + info.mempool_stats.tx_count > 0;
      out.push({ ...a, used });
      empty = used ? 0 : empty + 1;
      onProgress?.({
        chain: c + 1,
        chains: chains.length,
        label,
        checked: i + 1,
        found: out.filter((x) => x.used).length,
        empty,
      });
    }
  }
  return out;
}

function hexToBytes(hex: string) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

export interface UnsignedVaultTx {
  psbtBase64: string;
  feeSats: number;
  inputTotal: number;
  changeSats: number;
  changeAddress: string | null;
}

/** Build an unsigned PSBT that HME Vault can review and sign. */
export async function buildVaultPsbt(args: {
  pairing: VaultPairing;
  addresses: VaultAddress[];
  to: string;
  amountSats: number;
  feeRate: number;
  sendAll?: boolean;
}): Promise<UnsignedVaultTx> {
  const { bitcoin } = await libs();
  const { esplora } = await import("./esplora");
  const { pairing, addresses, to, feeRate } = args;
  const fpBytes = hexToBytes(pairing.fp);

  // Pool confirmed UTXOs from every used address.
  const pool: { u: { txid: string; vout: number; value: number }; a: VaultAddress }[] = [];
  for (const a of addresses.filter((x) => x.used)) {
    const utxos = await esplora.addressUtxosResolved(a.address);
    for (const u of utxos) if (u.status.confirmed) pool.push({ u, a });
  }
  pool.sort((l, r) => r.u.value - l.u.value);
  const vb = (a: VaultAddress) => (a.purpose === "84" ? 68 : 148);

  const picked: typeof pool = [];
  let total = 0;
  let fee = 0;
  const feeFor = (n: typeof pool, outs: number) =>
    Math.ceil(Math.max((11 + n.reduce((s, x) => s + vb(x.a), 0) + 34 * outs) * feeRate, 250));
  if (args.sendAll) {
    picked.push(...pool);
    total = pool.reduce((s, x) => s + x.u.value, 0);
    fee = feeFor(picked, 1);
  } else {
    for (const x of pool) {
      picked.push(x);
      total += x.u.value;
      fee = feeFor(picked, 2);
      if (total >= args.amountSats + fee) break;
    }
  }
  const amount = args.sendAll ? total - fee : args.amountSats;
  if (amount <= 0 || total < amount + fee) throw new Error("Not enough TXC for amount + fee.");
  const change = total - amount - fee;

  const psbt = new bitcoin.Psbt({ network: TXC_NETWORK });
  for (const { u, a } of picked) {
    const bip32Derivation = [{ masterFingerprint: fpBytes, path: a.path, pubkey: a.pubkey }];
    if (a.purpose === "84") {
      const script = bitcoin.payments.p2wpkh({ pubkey: a.pubkey, network: TXC_NETWORK }).output!;
      psbt.addInput({
        hash: u.txid,
        index: u.vout,
        witnessUtxo: { script, value: BigInt(u.value) },
        bip32Derivation,
      });
    } else {
      const hex = await esplora.txHex(u.txid);
      psbt.addInput({ hash: u.txid, index: u.vout, nonWitnessUtxo: checkedParent(bitcoin, hex, u), bip32Derivation });
    }
  }
  psbt.addOutput({ address: to, value: BigInt(amount) });

  let changeAddress: string | null = null;
  if (change >= 10_000) {
    // Change back to the next unused internal (/1) address of the largest input's type.
    const purpose = picked[0].a.purpose;
    const ch = addresses.find((x) => x.purpose === purpose && x.branch === 1 && !x.used);
    const c = ch ?? (await deriveVaultAddress(pairing, purpose, 1, 0));
    changeAddress = c.address;
    psbt.addOutput({
      address: c.address,
      value: BigInt(change),
      bip32Derivation: [{ masterFingerprint: fpBytes, path: c.path, pubkey: c.pubkey }],
    });
  }
  return {
    psbtBase64: psbt.toBase64(),
    feeSats: change >= 10_000 ? fee : fee + change,
    inputTotal: total,
    changeSats: change >= 10_000 ? change : 0,
    changeAddress,
  };
}

/** Check the signed hex Vault returned really spends the PSBT we built. */
export async function checkSignedTx(psbtBase64: string, signedHex: string): Promise<string> {
  const { bitcoin } = await libs();
  const hex = signedHex.trim().replace(/^0x/i, "");
  if (!/^[0-9a-f]+$/i.test(hex)) throw new Error("That QR isn't a signed transaction.");
  const tx = bitcoin.Transaction.fromHex(hex);
  const psbt = bitcoin.Psbt.fromBase64(psbtBase64, { network: TXC_NETWORK });
  const unsigned = psbt.txInputs;
  if (tx.ins.length !== unsigned.length) throw new Error("Signed transaction doesn't match this send.");
  tx.ins.forEach((inp, i) => {
    const a = unsigned[i];
    if (inp.index !== a.index || toHex(inp.hash) !== toHex(a.hash))
      throw new Error("Signed transaction doesn't match this send.");
  });
  const outs = psbt.txOutputs;
  if (tx.outs.length !== outs.length) throw new Error("Signed transaction doesn't match this send.");
  tx.outs.forEach((o, i) => {
    if (o.value !== outs[i].value) throw new Error("Signed transaction doesn't match this send.");
  });
  return hex;
}

// ---- HMQR2 framing (mirrors HME Vault src/lib/signer/qr-parts.ts) ----
export const PART_SIZE = 600;
export function toParts(text: string, size = PART_SIZE): string[] {
  if (text.length <= size) return [text];
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  const tag = (hash >>> 0).toString(16).padStart(8, "0");
  const total = Math.ceil(text.length / size);
  return Array.from(
    { length: total },
    (_, i) => `HMQR2:${tag}:${i + 1}/${total}:${text.slice(i * size, (i + 1) * size)}`,
  );
}
export class PartCollector {
  private parts = new Map<number, string>();
  total = 0;
  private tag = "";
  add(code: string): string | null {
    const m = /^HMQR2:([a-f0-9]{8}):(\d+)\/(\d+):([\s\S]+)$/.exec(code);
    const l = /^HMQR:(\d+)\/(\d+):([\s\S]+)$/.exec(code);
    if (!m && !l) return code;
    const n = Number(m ? m[2] : l![1]);
    const total = Number(m ? m[3] : l![2]);
    const chunk = m ? m[4] : l![3];
    const tag = m?.[1] ?? "legacy";
    if (!(n >= 1 && n <= total && total <= 6000)) throw new Error("Invalid QR part.");
    if (this.total && (this.total !== total || this.tag !== tag)) {
      this.parts.clear();
    }
    this.total = total;
    this.tag = tag;
    this.parts.set(n, chunk);
    if (this.parts.size !== total) return null;
    return Array.from({ length: total }, (_, i) => this.parts.get(i + 1)).join("");
  }
  get have() {
    return this.parts.size;
  }
  get held(): number[] {
    return [...this.parts.keys()].sort((a, b) => a - b);
  }
}

// ---- Bulk Omni token sends via Vault (Send To Many, 7 per transaction) ----
export const VAULT_STM_BATCH = 7;
export const VAULT_DUST = 10_000;

export function chunkRecipients<T>(list: T[], size = VAULT_STM_BATCH): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

export function estimateTokenBatchFee(inputs: number, recipients: number, feeRate: number): number {
  // legacy inputs, dust outputs, one change, one OP_RETURN (9 + 9n bytes payload)
  const vbytes = 11 + 148 * inputs + 34 * (recipients + 1) + 20 + 9 + 9 * recipients;
  return Math.ceil(Math.max(vbytes * feeRate, 250));
}

export interface TokenBatch {
  psbtBase64: string;
  feeSats: number;
  changeVout: number;
  changeValue: number;
}

/**
 * Build one unsigned token batch. Every input comes from `holder` (Omni sender
 * = input address) and TXC change returns to `holder`, so the next batch can
 * spend this batch's change right away (pass `prev`, the signed hex).
 * 1 recipient → Simple Send (type 0); 2–7 → Send To Many (type 7).
 */
export async function buildVaultTokenBatch(args: {
  pairing: VaultPairing;
  holder: VaultAddress;
  propertyId: number;
  recipients: { address: string; units: bigint }[];
  feeRate: number;
  prev?: { hex: string; vout: number; value: number };
}): Promise<TokenBatch> {
  const { bitcoin } = await libs();
  const { esplora } = await import("./esplora");
  const { buildOmniSendToManyScripts, buildOmniSimpleSendScript } = await import("./omni");
  const { pairing, holder, propertyId, recipients, feeRate } = args;
  if (holder.purpose !== "44") throw new Error("Tokens must be sent from a legacy T… address.");
  if (recipients.length < 1 || recipients.length > VAULT_STM_BATCH) throw new Error("1–7 recipients per batch.");
  const fpBytes = hexToBytes(pairing.fp);
  const deriv = [{ masterFingerprint: fpBytes, path: holder.path, pubkey: holder.pubkey }];

  let inputs: { txid: string; vout: number; value: number; hex: string }[];
  const need = (n: number) => recipients.length * VAULT_DUST + estimateTokenBatchFee(n, recipients.length, feeRate);
  if (args.prev) {
    const t = bitcoin.Transaction.fromHex(args.prev.hex);
    inputs = [{ txid: t.getId(), vout: args.prev.vout, value: args.prev.value, hex: args.prev.hex }];
  } else {
    const utxos = (await esplora.addressUtxosResolved(holder.address))
      .filter((u) => u.status.confirmed)
      .sort((a, b) => b.value - a.value);
    inputs = [];
    let tot = 0;
    for (const u of utxos) {
      inputs.push({ txid: u.txid, vout: u.vout, value: u.value, hex: "" });
      tot += u.value;
      if (tot >= need(inputs.length)) break;
    }
    for (const i of inputs) i.hex = await esplora.txHex(i.txid);
  }
  const total = inputs.reduce((s, i) => s + i.value, 0);
  const fee = estimateTokenBatchFee(inputs.length, recipients.length, feeRate);
  const change = total - recipients.length * VAULT_DUST - fee;
  if (change < VAULT_DUST)
    throw new Error(`Not enough TXC on ${holder.address} to pay dust + fee for this batch.`);

  const psbt = new bitcoin.Psbt({ network: TXC_NETWORK });
  for (const i of inputs)
    psbt.addInput({ hash: i.txid, index: i.vout, nonWitnessUtxo: checkedParent(bitcoin, i.hex, i), bip32Derivation: deriv });
  for (const r of recipients) psbt.addOutput({ address: r.address, value: BigInt(VAULT_DUST) });
  const scripts =
    recipients.length === 1
      ? [buildOmniSimpleSendScript(propertyId, recipients[0].units)]
      : buildOmniSendToManyScripts(propertyId, recipients.map((r, i) => ({ vout: i, amount: r.units })));
  for (const s of scripts) psbt.addOutput({ script: s, value: 0n });
  const changeVout = recipients.length + scripts.length;
  psbt.addOutput({ address: holder.address, value: BigInt(change), bip32Derivation: deriv });
  return { psbtBase64: psbt.toBase64(), feeSats: fee, changeVout, changeValue: change };
}
