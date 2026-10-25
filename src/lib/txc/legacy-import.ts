// Phase-2: read the previous TXC wallet's localStorage at the same origin
// and decrypt it using the same scheme as the backup file.
//
// Storage layout left behind by the old wallet:
//   localStorage["private-key"] — outer AES-CBC blob; same format as backup_*.txt
//   localStorage["wallet-list"] — base64( JSON array of { address, name, ... } )
//
// We zip wallet-list labels onto the decrypted WIFs by index.

import { decryptLegacyBackup, type LegacyBackupEntry } from "./legacy-backup";
import { importWif, normalizeTxcAddress } from "./wallet";

const PRIVATE_KEY_LS = "private-key";
const WALLET_LIST_LS = "wallet-list";
const APP_DATA_LS = "app-data";
const APP_SETTINGS_LS = "app-settings";

export interface LegacyWalletListEntry {
  address?: string;
  name?: string;
}

export interface LegacyImportItem {
  wif: string;
  /** "legacy" (P2PKH, type "0") or "segwit" (P2WPKH, type "1"). */
  type: "legacy" | "segwit";
  label?: string;
  /** Address from wallet-list, if present. Used to verify the address type. */
  legacyAddress?: string;
  /**
   * True when the old wallet listed an address and neither a legacy (T…) nor a
   * segwit (txc1…) address from this key matches it — funds may be on a
   * different address type, so the user must be warned before sweeping.
   */
  addressMismatch?: boolean;
}

/**
 * The old wallet's "type" flag is ambiguous ("1" was documented as P2SH in one
 * place and treated as segwit in another). When the old address is known,
 * derive both candidate addresses and pick whichever actually matches.
 */
async function resolveType(
  wif: string,
  guess: "legacy" | "segwit",
  legacyAddress?: string,
): Promise<{ type: "legacy" | "segwit"; addressMismatch: boolean }> {
  const want = legacyAddress ? normalizeTxcAddress(legacyAddress) : "";
  if (!want) return { type: guess, addressMismatch: false };
  for (const t of ["legacy", "segwit"] as const) {
    try {
      const a = await importWif(wif, undefined, t);
      if (normalizeTxcAddress(a.address) === want) return { type: t, addressMismatch: false };
    } catch {
      /* invalid key — fall through */
    }
  }
  return { type: guess, addressMismatch: true };
}

export function hasLegacyWalletData(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return localStorage.getItem(PRIVATE_KEY_LS) !== null;
  } catch {
    return false;
  }
}

export function readLegacyWalletList(): LegacyWalletListEntry[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(WALLET_LIST_LS);
    if (!raw) return [];
    const json = atob(raw.trim());
    const parsed = JSON.parse(json);
    if (!Array.isArray(parsed)) return [];
    return parsed as LegacyWalletListEntry[];
  } catch {
    return [];
  }
}

/**
 * Decrypt the legacy `private-key` localStorage blob using the user's old
 * password, then zip names/addresses from `wallet-list` onto each entry.
 */
export async function decryptLegacyFromLocalStorage(
  password: string,
): Promise<LegacyImportItem[]> {
  if (typeof window === "undefined") {
    throw new Error("Not running in a browser");
  }
  const blob = localStorage.getItem(PRIVATE_KEY_LS);
  if (!blob) throw new Error("No legacy wallet data found on this device.");

  const entries: LegacyBackupEntry[] = await decryptLegacyBackup(blob, password);
  const meta = readLegacyWalletList();

  return Promise.all(
    entries.map(async (e, i) => {
      const m = meta[i] ?? {};
      const { type, addressMismatch } = await resolveType(
        e.wif,
        e.type === "1" ? "segwit" : "legacy",
        m.address,
      );
      return {
        wif: e.wif,
        type,
        label: m.name?.trim() || undefined,
        legacyAddress: m.address,
        addressMismatch,
      };
    }),
  );
}

/** Remove keys the old wallet stored at this origin. Best-effort. */
export function wipeLegacyWalletData(): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.removeItem(PRIVATE_KEY_LS);
    localStorage.removeItem(WALLET_LIST_LS);
    localStorage.removeItem(APP_DATA_LS);
    localStorage.removeItem(APP_SETTINGS_LS);
  } catch {
    /* ignore */
  }
}
