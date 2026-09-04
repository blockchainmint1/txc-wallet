import type { EncryptedBlob } from "./crypto";

const KEY = "txc-wallet-vault-v1";

/**
 * A derivation path discovered outside this wallet's native base (e.g. the
 * same seed used in another wallet under a different coin type or account).
 */
export interface HdPathEntry {
  /** Account base path, e.g. "m/44'/0'/0'". */
  base: string;
  type: "legacy" | "segwit";
  /** Number of external (/0) addresses to derive. */
  externalCount: number;
  /** Number of change (/1) addresses to derive. */
  changeCount: number;
  label?: string;
}

export interface SeedEntry {
  mnemonic: string;
  label?: string;
  /** Legacy (BIP44 / P2PKH) addresses derived from this seed. */
  derivedCount: number;
  /** Native SegWit (BIP84 / P2WPKH) addresses derived from this seed. */
  segwitDerivedCount?: number;
  /** Legacy change-branch (/1) addresses derived from this seed. */
  changeDerivedCount?: number;
  /** SegWit change-branch (/1) addresses derived from this seed. */
  segwitChangeDerivedCount?: number;
  /** Foreign derivation paths discovered by the scanner. */
  extraPaths?: HdPathEntry[];
}

export interface VaultPayload {
  // Primary HD seed.
  mnemonic?: string;
  // Additional HD seeds (each independently derives its own accounts).
  extraSeeds?: SeedEntry[];
  // Imported single-key WIFs.
  imported?: { wif: string; label?: string; type?: "legacy" | "segwit" }[];
  // Number of derived receive addresses on the PRIMARY mnemonic.
  derivedCount: number;
  /** Number of native SegWit (BIP84) addresses on the primary mnemonic. */
  segwitDerivedCount?: number;
  /** Legacy change-branch (/1) addresses on the primary mnemonic. */
  changeDerivedCount?: number;
  /** SegWit change-branch (/1) addresses on the primary mnemonic. */
  segwitChangeDerivedCount?: number;
  /** Foreign derivation paths discovered by the scanner (primary mnemonic). */
  extraPaths?: HdPathEntry[];
  createdAt: number;
}


export function loadVault(): EncryptedBlob | null {
  if (typeof window === "undefined") return null;
  const raw = localStorage.getItem(KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as EncryptedBlob;
  } catch {
    return null;
  }
}

export function saveVault(blob: EncryptedBlob): void {
  localStorage.setItem(KEY, JSON.stringify(blob));
}

export function wipeVault(): void {
  localStorage.removeItem(KEY);
}

export function hasVault(): boolean {
  return loadVault() !== null;
}
