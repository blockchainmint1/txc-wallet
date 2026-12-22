// Wallet primitives: HD derivation, WIF import, address generation.
// Lazy-loads bitcoinjs-lib + tiny-secp256k1 (wasm) so SSR never touches them.
import { sha256 } from "@noble/hashes/sha256";
import { sha512 } from "@noble/hashes/sha512";
import { pbkdf2 } from "@noble/hashes/pbkdf2";
import bs58check from "bs58check";

import { BIP39_ENGLISH_WORDLIST } from "./bip39-wordlist";
import { TXC_BIP84_BASE, TXC_DERIVATION_BASE, TXC_NETWORK } from "./network";
import { parseExactPath, type PublicPathBrowser } from "./derivation-path";

export type AddressType = "legacy" | "segwit";

const BIP39_WORDS: readonly string[] = BIP39_ENGLISH_WORDLIST;

let walletLibsPromise: Promise<{
  bitcoin: typeof import("bitcoinjs-lib");
  BIP32: import("bip32").BIP32API;
  ecc: typeof import("@bitcoinerlab/secp256k1");
}> | null = null;

async function getLibs() {
  if (!walletLibsPromise) {
    walletLibsPromise = (async () => {
      const [bitcoin, bip32Mod, ecc] = await Promise.all([
        import("bitcoinjs-lib"),
        import("bip32"),
        import("@bitcoinerlab/secp256k1"),
      ]);
      const eccLib = (ecc as { default?: unknown }).default ?? ecc;
      bitcoin.initEccLib(eccLib as never);
      const BIP32 = bip32Mod.BIP32Factory(eccLib as never);
      return { bitcoin, BIP32, ecc: eccLib as typeof import("@bitcoinerlab/secp256k1") };
    })();
  }
  return walletLibsPromise;
}

function randomEntropy(size: number) {
  const crypto = globalThis.crypto;
  if (!crypto?.getRandomValues) {
    throw new Error("Secure browser crypto is unavailable");
  }
  const bytes = new Uint8Array(size);
  crypto.getRandomValues(bytes);
  return bytes;
}

function bytesToBinary(bytes: Uint8Array) {
  return Array.from(bytes, (byte) => byte.toString(2).padStart(8, "0")).join("");
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.startsWith("0x") ? hex.slice(2) : hex;
  if (clean.length % 2 !== 0) throw new Error("Invalid hex length");
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}


function entropyToMnemonic(entropy: Uint8Array) {
  const entropyBits = bytesToBinary(entropy);
  const checksumLength = entropy.length / 4;
  const checksumBits = bytesToBinary(sha256(entropy)).slice(0, checksumLength);
  const bits = entropyBits + checksumBits;
  const words = bits.match(/.{1,11}/g)?.map((chunk) => {
    return BIP39_WORDS[Number.parseInt(chunk, 2)];
  });

  if (!words || words.some((word) => !word)) {
    throw new Error("Failed to map entropy to BIP39 words");
  }

  return words.join(" ");
}

export interface AccountKey {
  index: number; // derivation index, or -1 for imported WIFs
  label: string;
  address: string;
  type: AddressType;
  /** Compressed secp256k1 public key — needed to build witnessUtxo scripts. */
  publicKey: Uint8Array;
  // Returns a signer for PSBT signing. Returns the private key bytes + pub.
  getSigner: () => Promise<Signer>;
  /**
   * Identifies which seed this address came from, so the UI can group every
   * derived address from the same mnemonic into one "HD wallet" view.
   * Format: "primary" for the vault's main mnemonic, "extra:N" for the Nth
   * additional seed, "wif:N" for the Nth imported WIF (each WIF is its own
   * group of one). Undefined = legacy/unknown — treated as standalone.
   */
  seedKey?: string;
  /** 0 = receive branch (default), 1 = change branch. */
  branch?: 0 | 1;
  /** True for addresses on another wallet's derivation path (not ours). */
  foreign?: boolean;
}

export interface Signer {
  publicKey: Uint8Array;
  privateKey: Uint8Array;
  sign: (hash: Uint8Array) => Uint8Array;
}


export async function generateMnemonic(strength: 128 | 256 = 128): Promise<string> {
  return entropyToMnemonic(randomEntropy(strength / 8));
}

/**
 * Standard form of a recovery phrase: lowercase, single spaces. Applied on
 * import so the seed matches what Electrum/Ledger/Trezor derive from the same
 * words. Existing stored phrases are NOT rewritten (that would move addresses).
 */
export function canonicalMnemonic(mnemonic: string): string {
  return mnemonic.normalize("NFKD").trim().toLowerCase().split(/\s+/).join(" ");
}

export async function validateMnemonic(mnemonic: string): Promise<boolean> {
  const words = mnemonic.trim().toLowerCase().split(/\s+/);
  if (![12, 15, 18, 21, 24].includes(words.length)) return false;
  const bits = words.map((word) => {
    const index = BIP39_WORDS.indexOf(word);
    return index < 0 ? null : index.toString(2).padStart(11, "0");
  });
  if (bits.some((bit) => bit === null)) return false;

  const joined = bits.join("");
  const checksumLength = words.length / 3;
  const entropyLength = joined.length - checksumLength;
  const entropyBits = joined.slice(0, entropyLength);
  const checksumBits = joined.slice(entropyLength);
  const entropy = new Uint8Array(entropyLength / 8);
  for (let i = 0; i < entropy.length; i += 1) {
    entropy[i] = Number.parseInt(entropyBits.slice(i * 8, i * 8 + 8), 2);
  }
  return bytesToBinary(sha256(entropy)).slice(0, checksumLength) === checksumBits;
}

function mnemonicToSeed(mnemonic: string, passphrase = "") {
  const encoder = new TextEncoder();
  const password = encoder.encode(mnemonic.normalize("NFKD"));
  const salt = encoder.encode(`mnemonic${passphrase}`.normalize("NFKD"));
  return pbkdf2(sha512, password, salt, { c: 2048, dkLen: 64 });
}

function addressFor(
  bitcoin: typeof import("bitcoinjs-lib"),
  pubkey: Uint8Array,
  type: AddressType,
): string {
  const payment =
    type === "segwit"
      ? bitcoin.payments.p2wpkh({ pubkey, network: TXC_NETWORK })
      : bitcoin.payments.p2pkh({ pubkey, network: TXC_NETWORK });
  const { address } = payment;
  if (!address) throw new Error("Failed to derive address");
  return address;
}

/** Address derived from the same pubkey using the opposite script type. */
export async function counterpartAddress(account: AccountKey): Promise<{ type: AddressType; address: string }> {
  const { bitcoin } = await getLibs();
  const otherType: AddressType = account.type === "segwit" ? "legacy" : "segwit";
  const address = addressFor(bitcoin, account.publicKey, otherType);
  return { type: otherType, address };
}

/** Output script (scriptPubKey) for an account's address type. Used for witnessUtxo. */
function scriptFor(
  bitcoin: typeof import("bitcoinjs-lib"),
  pubkey: Uint8Array,
  type: AddressType,
): Uint8Array {
  const payment =
    type === "segwit"
      ? bitcoin.payments.p2wpkh({ pubkey, network: TXC_NETWORK })
      : bitcoin.payments.p2pkh({ pubkey, network: TXC_NETWORK });
  if (!payment.output) throw new Error("Failed to derive output script");
  return payment.output;
}

function wifDecode(value: string): { version: number; privateKey: Uint8Array; compressed: boolean } {
  const decoder = (bs58check as unknown as { decode?: (s: string) => Uint8Array; default?: { decode?: (s: string) => Uint8Array } });
  const decode = decoder.decode ?? decoder.default?.decode;
  if (!decode) throw new Error("bs58check.decode unavailable");
  const buf = decode(value.trim());
  if (buf.length === 33) {
    return { version: buf[0], privateKey: buf.slice(1, 33), compressed: false };
  }
  if (buf.length === 34) {
    if (buf[33] !== 0x01) throw new Error("Invalid WIF compression flag");
    return { version: buf[0], privateKey: buf.slice(1, 33), compressed: true };
  }
  throw new Error(`Invalid WIF length ${buf.length}`);
}

/** Encode a 32-byte private key as a compressed WIF string for the TXC network. */
function wifEncode(privateKey: Uint8Array): string {
  const buf = new Uint8Array(34);
  buf[0] = TXC_NETWORK.wif;
  buf.set(privateKey, 1);
  buf[33] = 0x01; // compressed
  const encoder = (bs58check as unknown as { encode?: (b: Uint8Array) => string; default?: { encode?: (b: Uint8Array) => string } });
  const encode = encoder.encode ?? encoder.default?.encode;
  if (!encode) throw new Error("bs58check.encode unavailable");
  return encode(buf);
}


export async function deriveAccount(
  mnemonic: string,
  index: number,
  type: AddressType = "legacy",
  label?: string,
): Promise<AccountKey> {
  const { bitcoin, BIP32 } = await getLibs();
  const seed = mnemonicToSeed(mnemonic);
  const root = BIP32.fromSeed(seed, TXC_NETWORK);
  const base = type === "segwit" ? TXC_BIP84_BASE : TXC_DERIVATION_BASE;
  const child = root.derivePath(`${base}/${index}`);
  if (!child.privateKey) throw new Error("No private key derived");
  const pubkey = child.publicKey;
  const address = addressFor(bitcoin, pubkey, type);
  const tag = type === "segwit" ? "SegWit" : "Legacy";
  return {
    index,
    label: label ?? `${tag} ${index + 1}`,
    address,
    type,
    publicKey: pubkey,
    getSigner: async () => ({
      publicKey: pubkey,
      privateKey: child.privateKey!,
      sign: (hash) => child.sign(hash),
    }),
  };
}

/**
 * Derive a single HD address at an arbitrary BIP44 path component:
 *   m/44'/coin'/0'/{branch}/{index}    (legacy)
 *   m/84'/coin'/0'/{branch}/{index}    (segwit)
 *
 * Branch 0 = external (receive), 1 = internal (change). This is the read-only
 * counterpart to deriveAccount() — it returns just the address string, not a
 * signing-capable AccountKey, so it's safe to call in a tight scan loop.
 */
export async function deriveHdAddressAt(
  mnemonic: string,
  type: AddressType,
  branch: 0 | 1,
  index: number,
): Promise<string> {
  const { bitcoin, BIP32 } = await getLibs();
  const seed = mnemonicToSeed(mnemonic);
  const root = BIP32.fromSeed(seed, TXC_NETWORK);
  const accountBase = (type === "segwit" ? TXC_BIP84_BASE : TXC_DERIVATION_BASE).replace(/\/0$/, "");
  const child = root.derivePath(`${accountBase}/${branch}/${index}`);
  return addressFor(bitcoin, child.publicKey, type);
}

/**
 * Derive an address at an ARBITRARY account base path, e.g. "m/44'/0'/0'".
 * Other wallets sharing the same seed often use a different coin type or
 * account index; this lets us find and spend those funds too.
 */
export async function deriveHdAddressAtBase(
  mnemonic: string,
  accountBase: string,
  type: AddressType,
  branch: 0 | 1,
  index: number,
): Promise<string> {
  const { bitcoin, BIP32 } = await getLibs();
  const seed = mnemonicToSeed(mnemonic);
  const root = BIP32.fromSeed(seed, TXC_NETWORK);
  const child = root.derivePath(`${accountBase}/${branch}/${index}`);
  return addressFor(bitcoin, child.publicKey, type);
}

/** Read-only exact-path inspection. Never returns a private key or signing-capable account. */
export async function browseDerivationPath(
  mnemonic: string,
  value: string,
  type: AddressType,
): Promise<PublicPathBrowser> {
  const parsed = parseExactPath(value);
  const { bitcoin, BIP32 } = await getLibs();
  const seed = mnemonicToSeed(mnemonic);
  try {
    const root = BIP32.fromSeed(seed, TXC_NETWORK);
    const parent = parsed.parent === "m" ? root : root.derivePath(parsed.parent);
    const child = parsed.hardened ? parent.deriveHardened(parsed.index) : parent.derive(parsed.index);
    const result = { path: parsed.path, index: parsed.index, address: addressFor(bitcoin, child.publicKey, type) };
    if (parsed.hardened) return result;
    const publicParent = parent.neutered();
    return {
      ...result,
      at: (index) => {
        if (!Number.isInteger(index) || index < 0 || index > 2147483647) {
          throw new Error("Address index is out of range.");
        }
        return {
          path: `${parsed.parent}/${index}`,
          address: addressFor(bitcoin, publicParent.derive(index).publicKey, type),
        };
      },
    };
  } finally {
    seed.fill(0);
  }
}

/** Signing-capable counterpart of deriveHdAddressAtBase(). */
export async function deriveHdAccountAtBase(
  mnemonic: string,
  accountBase: string,
  type: AddressType,
  branch: 0 | 1,
  index: number,
  label?: string,
): Promise<AccountKey> {
  const { bitcoin, BIP32 } = await getLibs();
  const seed = mnemonicToSeed(mnemonic);
  const root = BIP32.fromSeed(seed, TXC_NETWORK);
  const child = root.derivePath(`${accountBase}/${branch}/${index}`);
  if (!child.privateKey) throw new Error("No private key derived");
  const pubkey = child.publicKey;
  const address = addressFor(bitcoin, pubkey, type);
  const branchTag = branch === 1 ? " change" : "";
  return {
    index,
    label: label ?? `${accountBase}/${branch}/${index}`,
    address,
    type,
    publicKey: pubkey,
    branch,
    foreign: true,
    getSigner: async () => ({
      publicKey: pubkey,
      privateKey: child.privateKey!,
      sign: (hash) => child.sign(hash),
    }),
  };
}

/**
 * Like deriveAccount() but explicit about both branch (external/internal) and
 * index. Returns a signing-capable AccountKey. Used when promoting a
 * discovered address (e.g. an internal change address holding funds) into a
 * full account that can spend.
 */
export async function deriveHdAccountAt(
  mnemonic: string,
  type: AddressType,
  branch: 0 | 1,
  index: number,
  label?: string,
): Promise<AccountKey> {
  const { bitcoin, BIP32 } = await getLibs();
  const seed = mnemonicToSeed(mnemonic);
  const root = BIP32.fromSeed(seed, TXC_NETWORK);
  const accountBase = (type === "segwit" ? TXC_BIP84_BASE : TXC_DERIVATION_BASE).replace(/\/0$/, "");
  const child = root.derivePath(`${accountBase}/${branch}/${index}`);
  if (!child.privateKey) throw new Error("No private key derived");
  const pubkey = child.publicKey;
  const address = addressFor(bitcoin, pubkey, type);
  const tag = type === "segwit" ? "SegWit" : "Legacy";
  const branchTag = branch === 1 ? " change" : "";
  return {
    index,
    label: label ?? `${tag}${branchTag} ${index + 1}`,
    address,
    type,
    publicKey: pubkey,
    branch,
    getSigner: async () => ({
      publicKey: pubkey,
      privateKey: child.privateKey!,
      sign: (hash) => child.sign(hash),
    }),
  };
}

/**
 * Derive the BIP32 extended public keys for a seed at the BIP44/BIP84 account
 * level (`m/44'/coin'/0'` and `m/84'/coin'/0'`). These xpubs can be imported
 * into watch-only wallets to monitor balances without exposing the seed.
 *
 * Note: TXC reuses Bitcoin's BIP32 version bytes (xpub/xprv), so both legacy
 * and SegWit chains are serialized with the `xpub` prefix. Watch-only tools
 * may need to be told the script type (P2PKH vs P2WPKH) explicitly.
 */
export async function deriveSeedXpubs(
  mnemonic: string,
): Promise<{ legacy: string; segwit: string }> {
  const { BIP32 } = await getLibs();
  const seed = mnemonicToSeed(mnemonic);
  const root = BIP32.fromSeed(seed, TXC_NETWORK);
  // Account-level paths (strip the trailing "/0" external-chain segment).
  const legacyAccountPath = TXC_DERIVATION_BASE.replace(/\/0$/, "");
  const segwitAccountPath = TXC_BIP84_BASE.replace(/\/0$/, "");
  const legacy = root.derivePath(legacyAccountPath).neutered().toBase58();
  const segwit = root.derivePath(segwitAccountPath).neutered().toBase58();
  return { legacy, segwit };
}

export async function importWif(
  wif: string,
  label?: string,
  type: AddressType = "legacy",
): Promise<AccountKey> {
  const { bitcoin, ecc } = await getLibs();
  const decoded = wifDecode(wif.trim());
  if (decoded.version !== TXC_NETWORK.wif) throw new Error("Invalid network version");
  if (!ecc.isPrivate(decoded.privateKey)) throw new Error("Private key not in range [1, n)");
  const pubkey = ecc.pointFromScalar(decoded.privateKey, decoded.compressed);
  if (!pubkey) throw new Error("Failed to derive public key");
  const address = addressFor(bitcoin, pubkey, type);
  return {
    index: -1,
    label: label ?? `Imported ${address.slice(0, 6)}…`,
    address,
    type,
    publicKey: pubkey,
    getSigner: async () => ({
      publicKey: pubkey,
      privateKey: decoded.privateKey,
      sign: (hash) => ecc.sign(hash, decoded.privateKey),
    }),
  };
}

/**
 * Normalize a TXC address. Bech32 (P2WPKH) addresses are case-insensitive
 * per BIP173 but must be all-lower or all-upper — mixed case fails decode.
 * Users frequently paste "TXC1q..." (uppercase HRP, lowercase data); lowercase
 * the whole string when the HRP matches. Legacy T-addresses (base58) are
 * case-sensitive and returned untouched.
 */
export function normalizeTxcAddress(addr: string): string {
  const trimmed = addr.trim();
  if (/^txc1/i.test(trimmed)) return trimmed.toLowerCase();
  return trimmed;
}

export async function validateTxcAddress(addr: string): Promise<boolean> {
  const { bitcoin } = await getLibs();
  try {
    bitcoin.address.toOutputScript(normalizeTxcAddress(addr), TXC_NETWORK);
    return true;
  } catch {
    return false;
  }
}

/** Export the active private key for any account as a compressed WIF string. */
export async function getAccountWif(account: AccountKey): Promise<string> {
  const signer = await account.getSigner();
  if (!signer.privateKey) throw new Error("This account does not expose a private key");
  return wifEncode(signer.privateKey);
}

/** Conservative vbyte cost for one input of the given type. */
export function estimateInputVBytes(type: AddressType): number {
  return type === "segwit" ? 68 : 148;
}
/**
 * Parent transaction of an old-style input, after confirming that the output
 * being spent really holds the amount the explorer reported. Change is worked
 * out from those amounts, so an under-reported coin would otherwise leave the
 * wallet as an unintended fee.
 */
export function checkedParent(
  bitcoin: typeof import("bitcoinjs-lib"),
  parentHex: string,
  u: { txid: string; vout: number; value: number },
): Uint8Array {
  const out = bitcoin.Transaction.fromHex(parentHex).outs[u.vout];
  if (!out || BigInt(out.value) !== BigInt(u.value)) {
    throw new Error(
      "The explorer reported an amount that does not match the blockchain record for one of your coins. Nothing was sent. Please try again shortly.",
    );
  }
  return hexToBytes(parentHex);
}

function inputVBytes(type: AddressType): number {
  return estimateInputVBytes(type);
}

// Build, sign, and broadcast a spend from a single account (1+ recipients).
// Handles both legacy P2PKH and native SegWit P2WPKH inputs.
export async function buildAndSign(args: {
  account: AccountKey;
  utxos: { txid: string; vout: number; value: number }[];
  outputs: { address: string; amountSats: number }[];
  feeRate: number; // sat/vB
}): Promise<{ hex: string; feeSats: number }> {
  const { bitcoin } = await getLibs();
  const { account, utxos, outputs, feeRate } = args;
  if (outputs.length === 0) throw new Error("No outputs");
  const signer = await account.getSigner();

  const { esplora } = await import("./esplora");
  // Only legacy inputs need the full prev tx hex (nonWitnessUtxo).
  const isSegwit = account.type === "segwit";
  const prevHexes = isSegwit
    ? []
    : await Promise.all(utxos.map((u) => esplora.txHex(u.txid)));
  const witnessScript = isSegwit ? scriptFor(bitcoin, account.publicKey, "segwit") : null;

  const psbt = new bitcoin.Psbt({ network: TXC_NETWORK });
  utxos.forEach((u, i) => {
    if (isSegwit) {
      psbt.addInput({
        hash: u.txid,
        index: u.vout,
        witnessUtxo: { script: witnessScript!, value: BigInt(u.value) },
      });
    } else {
      psbt.addInput({
        hash: u.txid,
        index: u.vout,
        nonWitnessUtxo: checkedParent(bitcoin, prevHexes[i], u),
      });
    }
  });

  const numOutputs = outputs.length + 1; // assume change
  const estVBytes = 11 + inputVBytes(account.type) * utxos.length + 34 * numOutputs;
  const fee = Math.ceil(Math.max(estVBytes * feeRate, 250));

  const sendTotal = outputs.reduce((s, o) => s + o.amountSats, 0);
  const totalIn = utxos.reduce((s, u) => s + u.value, 0);
  const change = totalIn - sendTotal - fee;
  if (change < 0) throw new Error("Insufficient funds for amount + fee");

  for (const o of outputs) {
    psbt.addOutput({ address: o.address, value: BigInt(o.amountSats) });
  }
  if (change >= 10_000) {
    psbt.addOutput({ address: account.address, value: BigInt(change) });
  }
  // If change is dust, it goes to miners as additional fee.

  const ecSigner = {
    publicKey: signer.publicKey,
    sign: (hash: Uint8Array) => signer.sign(new Uint8Array(hash)),
  };
  for (let i = 0; i < utxos.length; i++) {
    psbt.signInput(i, ecSigner as never);
  }

  psbt.finalizeAllInputs();
  const tx = psbt.extractTransaction();
  return { hex: tx.toHex(), feeSats: fee };
}

/**
 * Same as `buildAndSign`, but outputs may be either an address payment or a
 * raw scriptPubKey (e.g. an OP_RETURN). Used to build Omni Layer token txs:
 *   [{ address: recipient, amountSats: DUST }, { script: omniScript, amountSats: 0 }]
 * Change is sent back to the account's own address.
 */
export async function buildAndSignWithOutputs(args: {
  account: AccountKey;
  utxos: { txid: string; vout: number; value: number }[];
  outputs: { address?: string; script?: Uint8Array; amountSats: number }[];
  feeRate: number;
}): Promise<{ hex: string; feeSats: number }> {
  const { bitcoin } = await getLibs();
  const { account, utxos, outputs, feeRate } = args;
  if (outputs.length === 0) throw new Error("No outputs");
  const signer = await account.getSigner();
  const { esplora } = await import("./esplora");
  const isSegwit = account.type === "segwit";
  const prevHexes = isSegwit ? [] : await Promise.all(utxos.map((u) => esplora.txHex(u.txid)));
  const witnessScript = isSegwit ? scriptFor(bitcoin, account.publicKey, "segwit") : null;

  const psbt = new bitcoin.Psbt({ network: TXC_NETWORK });
  utxos.forEach((u, i) => {
    if (isSegwit) {
      psbt.addInput({
        hash: u.txid,
        index: u.vout,
        witnessUtxo: { script: witnessScript!, value: BigInt(u.value) },
      });
    } else {
      psbt.addInput({
        hash: u.txid,
        index: u.vout,
        nonWitnessUtxo: checkedParent(bitcoin, prevHexes[i], u),
      });
    }
  });

  // Conservative vsize estimate. OP_RETURN ~ 12-90 bytes; assume 50.
  const opReturnExtra = outputs.filter((o) => o.script).length * 50;
  const numAddrOuts = outputs.filter((o) => o.address).length + 1; // + change
  const estVBytes = 11 + inputVBytes(account.type) * utxos.length + 34 * numAddrOuts + opReturnExtra;
  const fee = Math.ceil(Math.max(estVBytes * feeRate, 250));

  const sendTotal = outputs.reduce((s, o) => s + o.amountSats, 0);
  const totalIn = utxos.reduce((s, u) => s + u.value, 0);
  const change = totalIn - sendTotal - fee;
  if (change < 0) throw new Error("Insufficient funds for amount + fee");

  for (const o of outputs) {
    if (o.script) {
      psbt.addOutput({ script: o.script, value: BigInt(o.amountSats) });
    } else if (o.address) {
      psbt.addOutput({ address: o.address, value: BigInt(o.amountSats) });
    }
  }
  if (change >= 10_000) {
    psbt.addOutput({ address: account.address, value: BigInt(change) });
  }

  const ecSigner = {
    publicKey: signer.publicKey,
    sign: (hash: Uint8Array) => signer.sign(new Uint8Array(hash)),
  };
  for (let i = 0; i < utxos.length; i++) {
    psbt.signInput(i, ecSigner as never);
  }
  psbt.finalizeAllInputs();
  const tx = psbt.extractTransaction();
  return { hex: tx.toHex(), feeSats: fee };
}


/**
 * Sweep ALL UTXOs from many accounts (mixed types OK) into a single destination.
 */
export async function buildAndSignSweep(args: {
  inputs: { account: AccountKey; utxos: { txid: string; vout: number; value: number }[] }[];
  destination: string;
  feeRate: number; // sat/vB
}): Promise<{ hex: string; feeSats: number; totalIn: number; sendAmount: number }> {
  const { bitcoin } = await getLibs();
  const { inputs, destination, feeRate } = args;
  const flat = inputs.flatMap((g) => g.utxos.map((u) => ({ ...u, account: g.account })));
  if (flat.length === 0) throw new Error("No UTXOs to sweep");

  const { esplora } = await import("./esplora");
  // Only need prev hex for legacy inputs.
  const legacyIdx = flat
    .map((f, i) => (f.account.type === "legacy" ? i : -1))
    .filter((i) => i >= 0);
  const legacyHexes = await Promise.all(
    legacyIdx.map((i) => esplora.txHex(flat[i].txid)),
  );
  const hexByIdx = new Map<number, string>();
  legacyIdx.forEach((i, k) => hexByIdx.set(i, legacyHexes[k]));

  const psbt = new bitcoin.Psbt({ network: TXC_NETWORK });
  flat.forEach((u, i) => {
    if (u.account.type === "segwit") {
      psbt.addInput({
        hash: u.txid,
        index: u.vout,
        witnessUtxo: {
          script: scriptFor(bitcoin, u.account.publicKey, "segwit"),
          value: BigInt(u.value),
        },
      });
    } else {
      psbt.addInput({
        hash: u.txid,
        index: u.vout,
        nonWitnessUtxo: checkedParent(bitcoin, hexByIdx.get(i)!, u),
      });
    }
  });

  const totalIn = flat.reduce((s, u) => s + u.value, 0);
  const inputCost = flat.reduce((s, u) => s + inputVBytes(u.account.type), 0);
  const estVBytes = 11 + inputCost + 34;
  const fee = Math.ceil(Math.max(estVBytes * feeRate, 250));
  const sendAmount = totalIn - fee;
  if (sendAmount < 546) throw new Error("Total balance too small to cover fee");

  psbt.addOutput({ address: destination, value: BigInt(sendAmount) });

  // Sign each input with its corresponding key
  for (let i = 0; i < flat.length; i++) {
    const signer = await flat[i].account.getSigner();
    const ecSigner = {
      publicKey: signer.publicKey,
      sign: (hash: Uint8Array) => signer.sign(new Uint8Array(hash)),
    };
    psbt.signInput(i, ecSigner as never);
  }

  psbt.finalizeAllInputs();
  const tx = psbt.extractTransaction();
  return { hex: tx.toHex(), feeSats: fee, totalIn, sendAmount };
}


/**
 * Build, sign, and return a transaction that spends UTXOs from MANY accounts
 * (potentially mixed legacy + segwit) to one or more recipient outputs, with
 * change routed back to a single change address. Each input is signed with
 * the key belonging to the account that owns the UTXO. Used by the HD
 * aggregated-view "send" flow so the user can spend the pooled balance of
 * every derived address in one click.
 */
export async function buildAndSignPooled(args: {
  inputs: { account: AccountKey; utxos: { txid: string; vout: number; value: number }[] }[];
  outputs: { address: string; amountSats: number }[];
  changeAddress: string;
  /**
   * Optional fresh change account (one of OUR keys on the change branch). When
   * given, change may go there even though it funded nothing — the key is
   * checked to really produce changeAddress.
   */
  changeAccount?: AccountKey;
  feeRate: number; // sat/vB
}): Promise<{ hex: string; feeSats: number; totalIn: number }> {
  const { bitcoin } = await getLibs();
  const { inputs, outputs, changeAddress, changeAccount, feeRate } = args;
  if (changeAccount) {
    if (changeAccount.address !== changeAddress) throw new Error("Change account does not match change address");
    if (addressFor(bitcoin, changeAccount.publicKey, changeAccount.type) !== changeAccount.address) {
      throw new Error("Change account does not match its key");
    }
  }
  if (outputs.length === 0) throw new Error("No outputs");
  const flat = inputs.flatMap((g) => g.utxos.map((u) => ({ ...u, account: g.account })));
  if (flat.length === 0) throw new Error("No UTXOs");

  const { esplora } = await import("./esplora");
  const legacyIdx = flat
    .map((f, i) => (f.account.type === "legacy" ? i : -1))
    .filter((i) => i >= 0);
  const legacyHexes = await Promise.all(legacyIdx.map((i) => esplora.txHex(flat[i].txid)));
  const hexByIdx = new Map<number, string>();
  legacyIdx.forEach((i, k) => hexByIdx.set(i, legacyHexes[k]));

  const psbt = new bitcoin.Psbt({ network: TXC_NETWORK });
  flat.forEach((u, i) => {
    if (u.account.type === "segwit") {
      psbt.addInput({
        hash: u.txid,
        index: u.vout,
        witnessUtxo: {
          script: scriptFor(bitcoin, u.account.publicKey, "segwit"),
          value: BigInt(u.value),
        },
      });
    } else {
      psbt.addInput({
        hash: u.txid,
        index: u.vout,
        nonWitnessUtxo: checkedParent(bitcoin, hexByIdx.get(i)!, u),
      });
    }
  });

  const inputCost = flat.reduce((s, u) => s + inputVBytes(u.account.type), 0);
  const numOutputs = outputs.length + 1; // assume change
  const estVBytes = 11 + inputCost + 34 * numOutputs;
  const fee = Math.ceil(Math.max(estVBytes * feeRate, 250));

  const sendTotal = outputs.reduce((s, o) => s + o.amountSats, 0);
  const totalIn = flat.reduce((s, u) => s + u.value, 0);
  const change = totalIn - sendTotal - fee;
  if (change < 0) throw new Error("Insufficient funds for amount + fee");
  if (change >= 10_000 && !changeAccount && !inputs.some(({ account }) => account.address === changeAddress)) {
    throw new Error("Unsafe change address: pooled change must return to an input-owning account");
  }

  for (const o of outputs) {
    psbt.addOutput({ address: o.address, value: BigInt(o.amountSats) });
  }
  if (change >= 10_000) {
    psbt.addOutput({ address: changeAddress, value: BigInt(change) });
  }

  for (let i = 0; i < flat.length; i++) {
    const signer = await flat[i].account.getSigner();
    const ecSigner = {
      publicKey: signer.publicKey,
      sign: (hash: Uint8Array) => signer.sign(new Uint8Array(hash)),
    };
    psbt.signInput(i, ecSigner as never);
  }
  psbt.finalizeAllInputs();
  const tx = psbt.extractTransaction();
  return { hex: tx.toHex(), feeSats: fee, totalIn };
}




/* ───── BIP137-style sign/verify message (Bitcoin/Litecoin compatible) ───── */

function varintEncode(n: number): Uint8Array {
  if (n < 0xfd) return new Uint8Array([n]);
  if (n <= 0xffff) {
    const b = new Uint8Array(3);
    b[0] = 0xfd; b[1] = n & 0xff; b[2] = (n >> 8) & 0xff;
    return b;
  }
  if (n <= 0xffffffff) {
    const b = new Uint8Array(5);
    b[0] = 0xfe;
    new DataView(b.buffer).setUint32(1, n, true);
    return b;
  }
  throw new Error("varint too large");
}

function concatBytes(...arrs: Uint8Array[]): Uint8Array {
  const len = arrs.reduce((s, a) => s + a.length, 0);
  const out = new Uint8Array(len);
  let off = 0;
  for (const a of arrs) { out.set(a, off); off += a.length; }
  return out;
}

function magicHash(message: string): Uint8Array {
  const enc = new TextEncoder();
  const prefix = enc.encode(TXC_NETWORK.messagePrefix);
  const msg = enc.encode(message);
  const buf = concatBytes(
    varintEncode(prefix.length),
    prefix,
    varintEncode(msg.length),
    msg,
  );
  return sha256(sha256(buf));
}

function bytesToBase64(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return btoa(s);
}
function base64ToBytes(s: string): Uint8Array {
  const bin = atob(s.trim());
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function signMessage(account: AccountKey, message: string): Promise<string> {
  const { ecc } = await getLibs();
  const signer = await account.getSigner();
  // Need raw private key — pull it from the signer via a closure on derive/import.
  const privKey = (signer as Signer & { privateKey?: Uint8Array }).privateKey;
  if (!privKey) throw new Error("Account does not expose a private key for signing");
  const hash = magicHash(message);
  const { signature, recoveryId } = ecc.signRecoverable(hash, privKey);
  // Compressed pubkey assumed (BIP32 + WIF default). Header = 27 + recId + 4.
  const header = 27 + recoveryId + 4;
  const out = new Uint8Array(65);
  out[0] = header;
  out.set(signature, 1);
  return bytesToBase64(out);
}

export async function verifyMessage(
  address: string,
  message: string,
  signatureB64: string,
): Promise<boolean> {
  const { bitcoin, ecc } = await getLibs();
  let bytes: Uint8Array;
  try { bytes = base64ToBytes(signatureB64); } catch { return false; }
  if (bytes.length !== 65) return false;
  const header = bytes[0];
  if (header < 27 || header > 42) return false;
  const compressed = ((header - 27) & 4) !== 0;
  const recoveryId = (header - 27) & 3;
  const sig = bytes.slice(1);
  const hash = magicHash(message);
  let pubkey: Uint8Array | null;
  try {
    pubkey = ecc.recover(hash, sig, recoveryId as 0 | 1 | 2 | 3, compressed);
  } catch {
    return false;
  }
  if (!pubkey) return false;
  try {
    // BIP137 message signing is defined against P2PKH addresses; verify against legacy.
    const derived = addressFor(bitcoin, pubkey, "legacy");
    return derived === address.trim();
  } catch {
    return false;
  }
}

