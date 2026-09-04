import type { EncryptedBlob } from "./crypto";

const KEY = "txc-wallet-vault-v1";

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
