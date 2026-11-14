import { useEffect, useMemo, useRef, useState, useCallback, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import QRCode from "qrcode";
import { Scanner } from "@/components/wallet/Scanner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import {
  CHANGE_LOOKAHEAD,
  CHANGE_USED_EVENT,
  changeHighWater,
  clearChangeLookahead,
  registerChangeLookahead,
} from "@/lib/txc/change";
import { Toaster } from "@/components/ui/sonner";
import { Copy, Eye, EyeOff, Loader2, LogOut, Plus, QrCode, RefreshCw, Send, ScanLine, ExternalLink, Trash2, FileSignature, Terminal, KeyRound, ChevronDown, Download, Activity, Gauge, Hash, DollarSign, ArrowDownLeft, ArrowUpRight, Archive, ArchiveRestore, BookUser, ShieldCheck, Settings, ShieldAlert, ArrowLeftRight, Key, GripVertical, Search } from "lucide-react";
import { loadOrder, saveOrder, applyOrder } from "@/lib/txc/order";

import { LegacyMigrationCard } from "@/components/wallet/LegacyMigrationCard";
import { QrScanButton } from "@/components/wallet/QrScanButton";
import { WatchOnlyDialog } from "@/components/wallet/WatchOnlyDialog";
import { VaultSignerDialog } from "@/components/wallet/VaultSignerDialog";
import { DerivationPathDialog, type BrowsePath } from "@/components/wallet/DerivationPathDialog";
import { MigrationScreen } from "@/components/wallet/MigrationScreen";
import { InstallButton } from "@/components/wallet/InstallButton";
import { hasLegacyWalletData } from "@/lib/txc/legacy-import";
import { isMigrationDone } from "@/lib/txc/legacy-detect";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { devError } from "@/lib/txc/log";
import { reportWalletDownloadOnce } from "@/lib/hme";
import {
  encryptJson,
  decryptJson,
  type EncryptedBlob,
} from "@/lib/txc/crypto";
import {
  hasVault,
  loadVault,
  saveVault,
  wipeVault,
  type VaultPayload,
  type HdPathEntry,
} from "@/lib/txc/storage";
import {
  generateMnemonic,
  validateMnemonic,
  canonicalMnemonic,
  deriveAccount,
  deriveHdAccountAt,
  deriveHdAccountAtBase,
  deriveSeedXpubs,
  browseDerivationPath,
  importWif,
  validateTxcAddress,
  normalizeTxcAddress,
  buildAndSign,
  buildAndSignSweep,
  signMessage,
  verifyMessage,
  estimateInputVBytes,
  type AccountKey,
  type AddressType,
  getAccountWif,
  counterpartAddress,
} from "@/lib/txc/wallet";
import { esplora, addressBalanceSats, partitionMatureUtxos, COINBASE_MATURITY, type AddressInfo, type Tx, type Utxo } from "@/lib/txc/esplora";
import { satsToTxc, txcToSats, formatTxc, satsToTxcShort } from "@/lib/txc/units";
import { parseSendCommand } from "@/lib/txc/send-command";
import { fetchTxcPrice, formatUsd, satsToUsd } from "@/lib/txc/price";
import {
  TXC_DEFAULT_FEE_RATE,
  TXC_DUST_SATS,
  TXC_EXPLORER_ADDR,
  TXC_EXPLORER_TX,
} from "@/lib/txc/network";
import { copySensitive } from "@/lib/txc/clipboard";
import { recordFailure, recordSuccess, remainingLockMs } from "@/lib/txc/throttle";
import { decryptLegacyBackup } from "@/lib/txc/legacy-backup";
import { loadArchived, setArchived as persistArchived } from "@/lib/txc/archive";
import { loadLabels, saveLabel, loadWalletNames, saveWalletName } from "@/lib/txc/labels";
import { useContacts, upsertContact, getContact, type Contact } from "@/lib/txc/contacts";
import { ContactsDialog } from "@/components/wallet/ContactsDialog";
import { SettingsDialog } from "@/components/wallet/SettingsDialog";
import { TokenList } from "@/components/wallet/tokens/TokenList";
import { TokenPicker, type TokenSelection } from "@/components/wallet/tokens/TokenPicker";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { sendToken } from "@/lib/txc/token-send";
import { parseOmniScriptHex, formatOmniAmount } from "@/lib/txc/omni";
import { getCachedProperty, lookupProperty, tokenLabel as omniTokenLabel } from "@/lib/txc/tokens";
import { discoverHd, discoverForeignPaths, type HdDiscoveryResult, type HdPathResult } from "@/lib/txc/hd";
import { HdGroupPanel, type HdGroup } from "@/components/wallet/HdGroupPanel";

export interface HdScanSummary {
  seeds: {
    seedLabel: string;
    legacy: HdDiscoveryResult;
    segwit: HdDiscoveryResult;
    /** Funded derivation paths found outside this wallet's native base. */
    foreign: HdPathResult[];
  }[];
}

// Persisted "show individual HD addresses" toggle (off = aggregate HD rows).
const SHOW_INDIVIDUAL_HD_KEY = "txc-show-individual-hd";
function loadShowIndividualHd(): boolean {
  if (typeof window === "undefined") return false;
  return window.localStorage.getItem(SHOW_INDIVIDUAL_HD_KEY) === "1";
}
function saveShowIndividualHd(v: boolean): void {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(SHOW_INDIVIDUAL_HD_KEY, v ? "1" : "0");
}

/**
 * Marker on an AccountKey that turns it into a *virtual* HD-group row.
 * The sidebar treats it like any other account (selectable, labeled), but
 * the main panel branches to <HdGroupPanel> instead of <AccountPanel>.
 */
interface AggregateAccountKey extends AccountKey {
  hdGroup: HdGroup;
}
function isAggregate(a: AccountKey): a is AggregateAccountKey {
  return Boolean((a as AggregateAccountKey).hdGroup);
}

/**
 * Group accounts by seed and synthesize one aggregate row per HD seed when
 * the user is in "HD-by-default" mode. Imported WIFs always stay as
 * individual rows (no seed to aggregate). Standalone untagged accounts also
 * stay individual (defensive: covers legacy session data without seedKey).
 */
function buildAggregateRows(accounts: AccountKey[], showIndividual: boolean): AccountKey[] {
  if (showIndividual) return accounts;
  const groups = new Map<string, AccountKey[]>();
  const standalone: AccountKey[] = [];
  for (const a of accounts) {
    if (!a.seedKey || a.seedKey.startsWith("wif:")) {
      standalone.push(a);
      continue;
    }
    const list = groups.get(a.seedKey) ?? [];
    list.push(a);
    groups.set(a.seedKey, list);
  }
  const rows: AccountKey[] = [];
  for (const [seedKey, addrs] of groups) {
    if (addrs.length === 1) {
      // Don't bother aggregating a single-address seed — show it directly.
      rows.push(addrs[0]);
      continue;
    }
    const groupLabel = loadWalletNames()[seedKey] ?? (seedKey === "primary"
      ? "Primary Wallet"
      : (() => {
          // Use the longest common label prefix (extras carry "Label #N").
          const base = addrs[0].label.replace(/\s+(sw)?#\d+$/, "").trim();
          return base || "HD Wallet";
        })());
    const first = addrs[0];
    const aggregate: AggregateAccountKey = {
      index: -2,
      label: groupLabel,
      address: first.address,        // canonical address for keying/ordering
      type: first.type,              // mixed in reality, but the badge will say HD
      publicKey: first.publicKey,
      getSigner: async () => { throw new Error("Aggregate row can't sign — select a member address"); },
      seedKey,
      hdGroup: { seedKey, label: groupLabel, addresses: addrs },
    };
    rows.push(aggregate);
  }
  return [...rows, ...standalone];
}


type Stage = "boot" | "migrate" | "unlock" | "create" | "import" | "restore" | "wallet" | "storage-error";

// In-memory derived wallet state — never contains mnemonic or passphrase.
interface WalletSession {
  accounts: AccountKey[];
  hasMnemonic: boolean;
  derivedCount: number;
}

/**
 * Derive every address on a foreign derivation path the scanner discovered
 * (same seed, different coin type / account index used by another wallet).
 */
async function derivePathEntries(
  mnemonic: string,
  entries: HdPathEntry[] | undefined,
  seedKey: string,
): Promise<AccountKey[]> {
  const out: AccountKey[] = [];
  for (const e of entries ?? []) {
    const tag = e.label || e.base;
    for (let i = 0; i < e.externalCount; i++) {
      const a = await deriveHdAccountAtBase(mnemonic, e.base, e.type, 0, i, `${tag} #${i + 1}`);
      out.push({ ...a, seedKey });
    }
    for (let i = 0; i < e.changeCount; i++) {
      const a = await deriveHdAccountAtBase(mnemonic, e.base, e.type, 1, i, `${tag} change#${i + 1}`);
      out.push({ ...a, seedKey });
    }
  }
  return out;
}

/**
 * Derive this app's own change-branch addresses for one seed: every index the
 * vault or the local high-water mark says was used (visible accounts), plus a
 * hidden lookahead of fresh ones used for pooled-send change.
 */
async function deriveNativeChange(
  mnemonic: string,
  seedKey: string,
  type: "legacy" | "segwit",
  vaultCount: number,
  label: (i: number, a: AccountKey) => string,
): Promise<AccountKey[]> {
  const used = Math.max(vaultCount, changeHighWater(seedKey, type));
  const out: AccountKey[] = [];
  for (let i = 0; i < used; i++) {
    const a = await deriveHdAccountAt(mnemonic, type, 1, i);
    out.push({ ...a, label: label(i, a), seedKey });
  }
  const ahead: AccountKey[] = [];
  for (let i = used; i < used + CHANGE_LOOKAHEAD; i++) {
    const a = await deriveHdAccountAt(mnemonic, type, 1, i);
    ahead.push({ ...a, label: label(i, a), seedKey });
  }
  registerChangeLookahead(seedKey, type, ahead);
  return out;
}

async function deriveAllAccounts(vault: VaultPayload): Promise<AccountKey[]> {
  clearChangeLookahead();
  const list: AccountKey[] = [];
  if (vault.mnemonic) {
    for (let i = 0; i < Math.max(1, vault.derivedCount); i++) {
      const a = await deriveAccount(vault.mnemonic, i, "legacy");
      list.push({ ...a, seedKey: "primary" });
    }
    for (let i = 0; i < (vault.segwitDerivedCount ?? 0); i++) {
      const a = await deriveAccount(vault.mnemonic, i, "segwit");
      list.push({ ...a, seedKey: "primary" });
    }
    // Change-branch (/1) addresses hold real funds after any send — they must
    // be part of the account list or their balance goes missing.
    list.push(...(await deriveNativeChange(vault.mnemonic, "primary", "legacy", vault.changeDerivedCount ?? 0, (_i, a) => a.label)));
    list.push(...(await deriveNativeChange(vault.mnemonic, "primary", "segwit", vault.segwitChangeDerivedCount ?? 0, (_i, a) => a.label)));
    for (const a of await derivePathEntries(vault.mnemonic, vault.extraPaths, "primary")) {
      list.push(a);
    }
  }
  for (const [si, s] of (vault.extraSeeds ?? []).entries()) {
    for (let i = 0; i < Math.max(1, s.derivedCount); i++) {
      const acct = await deriveAccount(s.mnemonic, i, "legacy");
      list.push({ ...acct, label: s.label ? `${s.label} #${i + 1}` : acct.label, seedKey: `extra:${si}` });
    }
    for (let i = 0; i < (s.segwitDerivedCount ?? 0); i++) {
      const acct = await deriveAccount(s.mnemonic, i, "segwit");
      list.push({ ...acct, label: s.label ? `${s.label} sw#${i + 1}` : acct.label, seedKey: `extra:${si}` });
    }
    list.push(...(await deriveNativeChange(s.mnemonic, `extra:${si}`, "legacy", s.changeDerivedCount ?? 0,
      (i, a) => (s.label ? `${s.label} change#${i + 1}` : a.label))));
    list.push(...(await deriveNativeChange(s.mnemonic, `extra:${si}`, "segwit", s.segwitChangeDerivedCount ?? 0,
      (i, a) => (s.label ? `${s.label} sw change#${i + 1}` : a.label))));
    for (const acct of await derivePathEntries(s.mnemonic, s.extraPaths, `extra:${si}`)) {
      list.push(acct);
    }
  }
  for (const [ii, imp] of (vault.imported ?? []).entries()) {
    try {
      const a = await importWif(imp.wif, imp.label, imp.type ?? "legacy");
      list.push({ ...a, seedKey: `wif:${ii}` });
    } catch (e) {
      devError(`Failed to import ${imp.label}:`, e);
    }
  }
  applyAccountLabels(list);
  return list;
}

/**
 * Apply browser-local naming to freshly derived accounts. Per-address custom
 * labels win; otherwise a wallet-level name (keyed by seedKey) replaces the
 * seed-derived label prefix while keeping any "#N" / "sw#N" index suffix.
 */
function applyAccountLabels(list: AccountKey[]): void {
  const labels = loadLabels();
  const walletNames = loadWalletNames();
  for (const a of list) {
    if (labels[a.address]) {
      a.label = labels[a.address];
      continue;
    }
    const wn = a.seedKey ? walletNames[a.seedKey] : undefined;
    if (wn) {
      const m = a.label.match(/^(.*?)(\s+sw?#\d+)$/);
      a.label = m ? `${wn}${m[2]}` : wn;
    }
  }
}


function triggerVaultDownload(): void {
  if (typeof window === "undefined") return;
  const blob = loadVault();
  if (!blob) return;
  const text = JSON.stringify(blob, null, 2);
  const file = new Blob([text], { type: "application/json" });
  const url = URL.createObjectURL(file);
  const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const a = document.createElement("a");
  a.href = url;
  a.download = `txc-wallet-backup-${ts}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function Wallet() {
  const [stage, setStage] = useState<Stage>("boot");
  const [session, setSession] = useState<WalletSession | null>(null);

  // A pooled send just used a fresh change address: show it right away so its
  // balance appears without needing to lock and unlock.
  useEffect(() => {
    const onUsed = (e: Event) => {
      const acct = (e as CustomEvent<AccountKey>).detail;
      if (!acct) return;
      setSession((s) =>
        s && !s.accounts.some((a) => a.address === acct.address)
          ? { ...s, accounts: [...s.accounts, acct] }
          : s,
      );
    };
    window.addEventListener(CHANGE_USED_EVENT, onUsed);
    return () => window.removeEventListener(CHANGE_USED_EVENT, onUsed);
  }, []);
  const [storageError, setStorageError] = useState<string | null>(null);

  useEffect(() => {
    try {
      const vaultThere = hasVault();
      // Forced migration only when there's NO vault yet but legacy data exists.
      if (!vaultThere && hasLegacyWalletData() && !isMigrationDone()) {
        setStage("migrate");
      } else {
        setStage(vaultThere ? "unlock" : "create");
      }
    } catch (e) {
      devError("Boot failed:", e);
      setStorageError(
        e instanceof Error ? e.message : "Browser storage is unavailable",
      );
      setStage("storage-error");
    }
    const t = window.setTimeout(() => {
      setStage((s) => {
        if (s !== "boot") return s;
        setStorageError("Initialization timed out. Try reloading the page.");
        return "storage-error";
      });
    }, 6000);
    return () => window.clearTimeout(t);
  }, []);


  const onUnlocked = async (v: VaultPayload) => {
    const accounts = await deriveAllAccounts(v);
    // Wipe v.mnemonic from our reference ASAP — it's not retained anywhere.
    setSession({
      accounts,
      hasMnemonic: Boolean(v.mnemonic),
      derivedCount: v.derivedCount ?? 1,
    });
    setStage("wallet");
    // Tell the honest.money hub once per device that this wallet is in use,
    // carrying the visitor's affiliate ref so referrers get credit.
    reportWalletDownloadOnce();
  };

  const lock = () => {
    setSession(null);
    setStage("unlock");
  };

  // Re-prompt for passphrase, derive next account, persist, return updated session.
  const addDerivedAccount = async (passphrase: string, type: AddressType = "legacy"): Promise<void> => {
    const blob = loadVault();
    if (!blob) throw new Error("Vault missing");
    const v = await decryptJson<VaultPayload>(blob, passphrase);
    if (!v.mnemonic) throw new Error("No seed in this wallet");
    const nextIdx = type === "segwit"
      ? (v.segwitDerivedCount ?? 0)
      : (v.derivedCount ?? 1);
    const newAcct = await deriveAccount(v.mnemonic, nextIdx, type);
    const updated: VaultPayload = {
      ...v,
      derivedCount: type === "legacy" ? nextIdx + 1 : (v.derivedCount ?? 1),
      segwitDerivedCount: type === "segwit" ? nextIdx + 1 : (v.segwitDerivedCount ?? 0),
    };
    const newBlob = await encryptJson(updated, passphrase);
    saveVault(newBlob);
    triggerVaultDownload();
    toast.success("Encrypted backup downloaded — keep it safe");
    (updated as { mnemonic?: string }).mnemonic = undefined;
    (v as { mnemonic?: string }).mnemonic = undefined;
    setSession((s) =>
      s ? { ...s, accounts: [...s.accounts, newAcct], derivedCount: updated.derivedCount } : s,
    );
  };

  // Import another seed phrase OR WIF private key into the existing vault.
  const importMore = async (passphrase: string, value: string, label?: string): Promise<void> => {
    const blob = loadVault();
    if (!blob) throw new Error("Vault missing");
    const v = await decryptJson<VaultPayload>(blob, passphrase);
    const text = value.trim();
    if (!text) throw new Error("Empty value");

    const updated: VaultPayload = { ...v };
    const newAccounts: AccountKey[] = [];

    if (text.split(/\s+/).length >= 12) {
      const phrase = canonicalMnemonic(text);
      const ok = await validateMnemonic(phrase);
      if (!ok) throw new Error("Invalid BIP39 mnemonic");
      const existing = updated.extraSeeds ?? [];
      const entry = { mnemonic: phrase, label: label?.trim() || `Seed ${existing.length + 2}`, derivedCount: 1 };
      updated.extraSeeds = [...existing, entry];
      const acct = await deriveAccount(phrase, 0);
      newAccounts.push({ ...acct, label: `${entry.label} #1` });
    } else {
      const acct = await importWif(text, label?.trim() || undefined);
      updated.imported = [...(updated.imported ?? []), { wif: text, label: acct.label }];
      newAccounts.push(acct);
    }

    const newBlob = await encryptJson(updated, passphrase);
    saveVault(newBlob);
    triggerVaultDownload();
    toast.success("Encrypted backup downloaded — keep it safe");
    (updated as { mnemonic?: string }).mnemonic = undefined;
    (v as { mnemonic?: string }).mnemonic = undefined;
    setSession((s) =>
      s ? { ...s, accounts: [...s.accounts, ...newAccounts], hasMnemonic: s.hasMnemonic || Boolean(updated.mnemonic) } : s,
    );
  };

  // Bulk-import a list of WIFs (e.g. from a legacy backup sweep) into the vault.
  // Skips WIFs whose address is already present. Returns how many were added.
  const importWifBulk = async (
    passphrase: string,
    items: { wif: string; label?: string; type?: AddressType }[],
  ): Promise<number> => {
    const blob = loadVault();
    if (!blob) throw new Error("Vault missing");
    const v = await decryptJson<VaultPayload>(blob, passphrase);
    const importedList: NonNullable<VaultPayload["imported"]> = [...(v.imported ?? [])];
    const updated: VaultPayload = { ...v, imported: importedList };
    const existingWifs = new Set(importedList.map((i) => i.wif));
    const newAccounts: AccountKey[] = [];
    let added = 0;
    for (const it of items) {
      const wif = it.wif.trim();
      if (!wif || existingWifs.has(wif)) continue;
      try {
        const type: AddressType = it.type ?? "legacy";
        const acct = await importWif(wif, it.label?.trim() || undefined, type);
        if (session?.accounts.some((a) => a.address === acct.address)) continue;
        importedList.push({ wif, label: acct.label, type });
        existingWifs.add(wif);
        newAccounts.push(acct);
        added += 1;
      } catch (e) {
        devError("Bulk import skip:", e);
      }
    }
    if (added === 0) {
      (v as { mnemonic?: string }).mnemonic = undefined;
      return 0;
    }
    const newBlob = await encryptJson(updated, passphrase);
    saveVault(newBlob);
    triggerVaultDownload();
    toast.success("Encrypted backup downloaded — keep it safe");
    (updated as { mnemonic?: string }).mnemonic = undefined;
    (v as { mnemonic?: string }).mnemonic = undefined;
    setSession((s) => (s ? { ...s, accounts: [...s.accounts, ...newAccounts] } : s));
    return added;
  };



  // Re-encrypt the entire vault under a new passphrase.
  const changePassphrase = async (current: string, next: string): Promise<void> => {
    if (next.length < 12) throw new Error("New password must be at least 12 characters");
    const blob = loadVault();
    if (!blob) throw new Error("Vault missing");
    const v = await decryptJson<VaultPayload>(blob, current);
    const newBlob = await encryptJson(v, next);
    saveVault(newBlob);
    (v as { mnemonic?: string }).mnemonic = undefined;
  };

  // Download the encrypted vault blob exactly as it sits in localStorage.
  // No passphrase required to read it — it's already encrypted.
  const downloadBackup = (): void => {
    triggerVaultDownload();
  };


  // Reveal the WIF private key for a single address. Always requires passphrase.
  const revealWif = async (passphrase: string, address: string): Promise<string> => {
    const blob = loadVault();
    if (!blob) throw new Error("Vault missing");
    const v = await decryptJson<VaultPayload>(blob, passphrase);
    try {
      const accs = await deriveAllAccounts(v);
      const match = accs.find((a) => a.address === address);
      if (!match) throw new Error("Address not found in this vault");
      return await getAccountWif(match);
    } finally {
      (v as { mnemonic?: string }).mnemonic = undefined;
    }
  };

  // Reveal account-level xpubs for every HD seed in the vault. Xpubs are not
  // secret in the same sense as the seed, but they expose every address in the
  // account — gated behind the passphrase so casual screen-sharers can't grab
  // them. Imported single-key WIFs have no xpub (no derivation tree).
  const revealXpubs = async (
    passphrase: string,
  ): Promise<{ label: string; legacy: string; segwit: string }[]> => {
    const blob = loadVault();
    if (!blob) throw new Error("Vault missing");
    const v = await decryptJson<VaultPayload>(blob, passphrase);
    try {
      const out: { label: string; legacy: string; segwit: string }[] = [];
      if (v.mnemonic) {
        const x = await deriveSeedXpubs(v.mnemonic);
        out.push({ label: "Primary seed", ...x });
      }
      for (const [i, s] of (v.extraSeeds ?? []).entries()) {
        const x = await deriveSeedXpubs(s.mnemonic);
        out.push({ label: s.label || `Seed ${i + 2}`, ...x });
      }
      if (out.length === 0) throw new Error("This vault has no HD seeds (only imported keys)");
      return out;
    } finally {
      (v as { mnemonic?: string }).mnemonic = undefined;
    }
  };

  const browsePath: BrowsePath = async (password, seedKey, path, type) => {
    if (remainingLockMs() > 0) throw new Error(`Too many attempts — wait ${Math.ceil(remainingLockMs() / 1000)}s`);
    const blob = loadVault();
    if (!blob) throw new Error("Wallet missing");
    let payload: VaultPayload;
    try {
      payload = await decryptJson<VaultPayload>(blob, password);
    } catch {
      recordFailure();
      throw new Error("Wrong password");
    }
    recordSuccess();
    try {
      const extraIndex = /^extra:\d+$/.test(seedKey) ? Number(seedKey.slice(6)) : -1;
      const mnemonic = seedKey === "primary" ? payload.mnemonic : payload.extraSeeds?.[extraIndex]?.mnemonic;
      if (!mnemonic) throw new Error("Select a wallet with recovery words; imported single keys have no derivation path.");
      return await browseDerivationPath(mnemonic, path, type);
    } finally {
      payload.mnemonic = undefined;
      payload.extraSeeds = undefined;
    }
  };

  // Rename an account label (browser-local storage).
  const renameAccount = (address: string, newLabel: string) => {
    saveLabel(address, newLabel);
    setSession((s) =>
      s
        ? {
            ...s,
            accounts: s.accounts.map((ac) =>
              ac.address === address ? { ...ac, label: newLabel } : ac
            ),
          }
        : s
    );
  };

  // Rename a whole wallet (every address derived from one seed). Stored
  // unencrypted by seedKey; per-address custom labels still take precedence.
  const renameWallet = (seedKey: string, name: string) => {
    saveWalletName(seedKey, name);
    setSession((s) => {
      if (!s) return s;
      const accounts = s.accounts.map((ac) => ({ ...ac }));
      applyAccountLabels(accounts);
      return { ...s, accounts };
    });
  };

  /**
   * Walk every seed in the vault with BIP44 gap-limit discovery, find any
   * addresses with on-chain activity that aren't yet in the visible account
   * list, and bump the vault's derivedCount so they show up.
   *
   * Returns a summary that the UI can display (per-seed × per-type results,
   * including internal/change-branch addresses which can't be spent from yet
   * but should be reported so the user knows where their funds are).
   */
  const scanHd = async (
    passphrase: string,
  ): Promise<HdScanSummary> => {
    const blob = loadVault();
    if (!blob) throw new Error("Vault missing");
    const v = await decryptJson<VaultPayload>(blob, passphrase);
    const seeds: { label: string; mnemonic: string; seedKey: "primary" | number }[] = [];
    if (v.mnemonic) seeds.push({ label: "Primary seed", mnemonic: v.mnemonic, seedKey: "primary" });
    (v.extraSeeds ?? []).forEach((s, i) => {
      seeds.push({ label: s.label || `Seed ${i + 2}`, mnemonic: s.mnemonic, seedKey: i });
    });
    if (seeds.length === 0) {
      (v as { mnemonic?: string }).mnemonic = undefined;
      throw new Error("No HD seeds in this vault — nothing to scan");
    }
    const results: HdScanSummary["seeds"] = [];
    const updated: VaultPayload = { ...v };
    for (const s of seeds) {
      const [legacy, segwit] = await Promise.all([
        discoverHd(s.mnemonic, "legacy"),
        discoverHd(s.mnemonic, "segwit"),
      ]);
      // Same seed, other wallets: probe common foreign derivation bases and
      // adopt any that actually hold history, so their funds show up here.
      const foreign = await discoverForeignPaths(s.mnemonic);
      const pathEntries: HdPathEntry[] = foreign.map((f) => ({
        base: f.candidate.base,
        type: f.candidate.type,
        externalCount: f.externalHighIndex + 1,
        changeCount: f.internalHighIndex + 1,
        label: f.candidate.label,
      }));
      const mergePaths = (existing: HdPathEntry[] | undefined): HdPathEntry[] => {
        const map = new Map<string, HdPathEntry>();
        for (const e of existing ?? []) map.set(`${e.base}|${e.type}`, e);
        for (const e of pathEntries) {
          const k = `${e.base}|${e.type}`;
          const prev = map.get(k);
          map.set(k, prev
            ? { ...prev, externalCount: Math.max(prev.externalCount, e.externalCount), changeCount: Math.max(prev.changeCount, e.changeCount) }
            : e);
        }
        return [...map.values()].filter((e) => e.externalCount > 0 || e.changeCount > 0);
      };

      // Bump derivedCount so previously-unseen external addresses appear as accounts.
      if (s.seedKey === "primary") {
        updated.derivedCount = Math.max(updated.derivedCount ?? 0, legacy.externalHighIndex + 1);
        updated.segwitDerivedCount = Math.max(updated.segwitDerivedCount ?? 0, segwit.externalHighIndex + 1);
        updated.changeDerivedCount = Math.max(updated.changeDerivedCount ?? 0, legacy.internalHighIndex + 1);
        updated.segwitChangeDerivedCount = Math.max(updated.segwitChangeDerivedCount ?? 0, segwit.internalHighIndex + 1);
        updated.extraPaths = mergePaths(updated.extraPaths);
      } else {
        const arr = [...(updated.extraSeeds ?? [])];
        const entry = arr[s.seedKey];
        if (entry) {
          arr[s.seedKey] = {
            ...entry,
            derivedCount: Math.max(entry.derivedCount ?? 0, legacy.externalHighIndex + 1),
            segwitDerivedCount: Math.max(entry.segwitDerivedCount ?? 0, segwit.externalHighIndex + 1),
            changeDerivedCount: Math.max(entry.changeDerivedCount ?? 0, legacy.internalHighIndex + 1),
            segwitChangeDerivedCount: Math.max(entry.segwitChangeDerivedCount ?? 0, segwit.internalHighIndex + 1),
            extraPaths: mergePaths(entry.extraPaths),
          };
          updated.extraSeeds = arr;
        }
      }
      const unresolved = [...legacy.unresolved, ...segwit.unresolved];
      if (unresolved.length > 0) {
        toast.warning(
          `${s.label}: explorer didn't answer for ${unresolved.length} address${unresolved.length === 1 ? "" : "es"} — balances may be incomplete. Run the scan again.`,
        );
      }
      results.push({ seedLabel: s.label, legacy, segwit, foreign });
    }
    // Save the bumped counts and re-derive.
    const newBlob = await encryptJson(updated, passphrase);
    saveVault(newBlob);
    const newAccounts = await deriveAllAccounts(updated);
    (updated as { mnemonic?: string }).mnemonic = undefined;
    (v as { mnemonic?: string }).mnemonic = undefined;
    setSession((cur) => (cur ? { ...cur, accounts: newAccounts, derivedCount: updated.derivedCount } : cur));
    return { seeds: results };
  };

  return (
    <div className="min-h-screen bg-background text-foreground">
      <Toaster richColors position="top-center" />
      <header className="border-b border-border">
        <div className="mx-auto flex max-w-5xl items-center justify-between px-4 py-4">
          <div className="flex items-center gap-2">
            <img
              src="/favicon.png"
              alt=""
              width={32}
              height={32}
              className="h-8 w-8 rounded-md"
            />
            <div>
              <h1 className="text-base font-semibold leading-tight">TEXITcoin Wallet</h1>
              <p className="text-xs text-muted-foreground leading-tight">
                Non-custodial · Browser-only
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <InstallButton />
            {stage === "wallet" && (
              <Button variant="ghost" size="sm" onClick={lock}>
                <LogOut className="mr-2 h-4 w-4" /> Lock
              </Button>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-4 py-8">
        {stage === "boot" && (
          <div className="flex items-center justify-center py-16 text-muted-foreground">
            <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Initializing…
          </div>
        )}
        {stage === "storage-error" && (
          <div className="mx-auto max-w-md rounded-lg border border-border bg-card p-6 text-center">
            <h2 className="mb-2 text-base font-semibold">Browser storage blocked</h2>
            <p className="mb-4 text-sm text-muted-foreground">
              {storageError ?? "This wallet needs localStorage to save your encrypted vault."}
              {" "}Disable private/incognito mode or allow site data for this origin, then reload.
            </p>
            <Button
              size="sm"
              onClick={() => typeof window !== "undefined" && window.location.reload()}
            >
              Reload
            </Button>
          </div>
        )}
        {stage === "migrate" && <MigrationScreen />}
        {stage === "unlock" && (
          <>
            <LegacyMigrationCard
              onAddToVault={(passphrase, items) => importWifBulk(passphrase, items)}
            />
            <UnlockScreen
              onUnlocked={onUnlocked}
              onCreate={() => setStage("create")}
            />
          </>
        )}
        {(stage === "create" || stage === "import" || stage === "restore") && (
          <CreateOrImportScreen
            mode={stage}
            switchMode={(m) => setStage(m)}
            onCreated={onUnlocked}
          />
        )}
        {stage === "wallet" && session && (
          <WalletScreen
            session={session}
            onAddDerived={addDerivedAccount}
            onImportMore={importMore}
            onImportWifBulk={importWifBulk}
            onChangePassphrase={changePassphrase}
            onDownloadBackup={downloadBackup}
            onRevealWif={revealWif}
            onRevealXpubs={revealXpubs}
            onBrowsePath={browsePath}
            onRenameAccount={renameAccount}
            onRenameWallet={renameWallet}
            onScanHd={scanHd}
          />
        )}
      </main>

      <footer className="mx-auto max-w-5xl px-4 py-6 text-xs text-muted-foreground">
        <p>Beta software — always back up your recovery words. Keys never leave this device.</p>
        <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
          <span>
            Part of the{" "}
            <a href="https://honest.money" className="underline hover:text-foreground">
              honest.money
            </a>{" "}
            ecosystem
          </span>
          <Link to="/terms" className="underline hover:text-foreground">
            Terms
          </Link>
          <Link to="/privacy" className="underline hover:text-foreground">
            Privacy
          </Link>
          <Link to="/manifesto" className="underline hover:text-foreground">
            Manifesto
          </Link>
          <a href="https://texitcoin.org/build" className="underline hover:text-foreground">
            Build docs
          </a>
        </p>
      </footer>
    </div>
  );
}


/* ───────────────────────── Unlock ───────────────────────── */

function UnlockScreen({
  onUnlocked,
  onCreate,
}: {
  onUnlocked: (v: VaultPayload) => void;
  onCreate: () => void;
}) {
  const [pass, setPass] = useState("");
  const [busy, setBusy] = useState(false);
  const [lockMs, setLockMs] = useState(() => remainingLockMs());

  useEffect(() => {
    if (lockMs <= 0) return;
    const i = setInterval(() => setLockMs(remainingLockMs()), 250);
    return () => clearInterval(i);
  }, [lockMs]);

  const unlock = async () => {
    if (remainingLockMs() > 0) {
      toast.error(`Too many attempts — wait ${Math.ceil(remainingLockMs() / 1000)}s`);
      return;
    }
    const blob = loadVault();
    if (!blob) {
      toast.error("No wallet found");
      return;
    }
    setBusy(true);
    let payload: VaultPayload;
    try {
      payload = await decryptJson<VaultPayload>(blob, pass);
    } catch {
      const { lockedUntil } = recordFailure();
      setLockMs(Math.max(0, lockedUntil - Date.now()));
      toast.error("Wrong password");
      setBusy(false);
      return;
    }
    recordSuccess();
    try {
      await onUnlocked(payload);
      setPass("");
      (payload as { mnemonic?: string }).mnemonic = undefined;
    } catch (e) {
      devError("onUnlocked failed:", e);
      toast.error(
        e instanceof Error
          ? `Unlocked, but loading wallet failed: ${e.message}`
          : "Unlocked, but loading wallet failed",
      );
    } finally {
      setBusy(false);
    }
  };


  return (
    <Card className="mx-auto max-w-md">
      <CardHeader>
        <CardTitle>Unlock wallet</CardTitle>
        <CardDescription>Enter the password you used to encrypt this wallet.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div>
          <Label htmlFor="pass">Password</Label>
          <Input
            id="pass"
            type="password"
            value={pass}
            onChange={(e) => setPass(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && unlock()}
            autoFocus
          />
        </div>
        <Button className="w-full" disabled={busy || !pass || lockMs > 0} onClick={unlock}>
          {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          {lockMs > 0 ? `Locked — ${Math.ceil(lockMs / 1000)}s` : "Unlock"}
        </Button>
        <div className="flex items-center justify-between pt-2 text-sm">
          <button className="text-muted-foreground hover:text-foreground" onClick={onCreate}>
            Create or import a different wallet
          </button>
          <button
            className="text-destructive hover:underline"
            onClick={() => {
              if (confirm("This will erase the encrypted wallet from this browser. Continue?")) {
                wipeVault();
                onCreate();
              }
            }}
          >
            Wipe
          </button>
        </div>
      </CardContent>
    </Card>
  );
}

/* ───────────────────────── Create / Import ───────────────────────── */

function CreateOrImportScreen({
  mode,
  switchMode,
  onCreated,
}: {
  mode: "create" | "import" | "restore";
  switchMode: (m: "create" | "import" | "restore") => void;
  onCreated: (v: VaultPayload) => void;
}) {
  const [mnemonic, setMnemonic] = useState("");
  const [importValue, setImportValue] = useState("");
  const [pass1, setPass1] = useState("");
  const [pass2, setPass2] = useState("");
  const [showSeed, setShowSeed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [restoreBlob, setRestoreBlob] = useState<EncryptedBlob | null>(null);
  const [restoreFileName, setRestoreFileName] = useState<string>("");
  const [vaultSelected, setVaultSelected] = useState(false);
  const [vaultOpen, setVaultOpen] = useState(false);
  const [vaultEntry, setVaultEntry] = useState<"home" | "pair">("pair");

  useEffect(() => {
    if (mode === "create" && !mnemonic) {
      generateMnemonic(128).then(setMnemonic).catch(() => {
        toast.error("Could not generate mnemonic");
      });
    }
  }, [mode, mnemonic]);

  const save = async () => {
    if (mode === "restore") {
      if (!restoreBlob) return toast.error("Choose a backup file first");
      if (!pass1) return toast.error("Enter the password used to encrypt the backup");
      setBusy(true);
      try {
        const payload = await decryptJson<VaultPayload>(restoreBlob, pass1);
        saveVault(restoreBlob);
        onCreated(payload);
        setPass1("");
        setPass2("");
        setRestoreBlob(null);
        setRestoreFileName("");
      } catch (e) {
        devError(e);
        toast.error("Wrong password or corrupt backup file");
      } finally {
        setBusy(false);
      }
      return;
    }

    if (pass1.length < 12) return toast.error("Password must be at least 12 characters");
    if (pass1 !== pass2) return toast.error("Passwords don't match");

    setBusy(true);
    try {
      const payload: VaultPayload = {
        derivedCount: 1,
        createdAt: Date.now(),
      };

      if (mode === "create") {
        if (!acknowledged) {
          toast.error("Confirm you've backed up the seed first");
          setBusy(false);
          return;
        }
        payload.mnemonic = mnemonic.trim();
      } else {
        const v = importValue.trim();
        if (!v) return toast.error("Paste a seed phrase or WIF");
        if (v.split(/\s+/).length >= 12) {
          const phrase = canonicalMnemonic(v);
          const ok = await validateMnemonic(phrase);
          if (!ok) {
            toast.error("Invalid BIP39 mnemonic");
            setBusy(false);
            return;
          }
          payload.mnemonic = phrase;
        } else {
          try {
            const acct = await importWif(v);
            payload.imported = [{ wif: v, label: acct.label }];
          } catch {
            toast.error("Invalid WIF private key");
            setBusy(false);
            return;
          }
        }
      }

      const blob = await encryptJson(payload, pass1);
      saveVault(blob);
      triggerVaultDownload();
      toast.success("Encrypted backup downloaded — keep it safe");
      onCreated(payload);
      // Scrub sensitive locals from this component.
      setMnemonic("");
      setImportValue("");
      setPass1("");
      setPass2("");
    } catch (e) {
      devError(e);
      toast.error("Failed to create wallet");
    } finally {
      setBusy(false);
    }
  };

  const onPickBackup = async (file: File | null) => {
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as EncryptedBlob;
      if (!parsed || parsed.v !== 1 || !parsed.salt || !parsed.iv || !parsed.ct) {
        throw new Error("Not a TXC wallet backup file");
      }
      setRestoreBlob(parsed);
      setRestoreFileName(file.name);
    } catch (e) {
      setRestoreBlob(null);
      setRestoreFileName("");
      toast.error(e instanceof Error ? e.message : "Could not read backup file");
    }
  };


  return (
    <Card className="mx-auto max-w-xl">
      <CardHeader>
        <CardTitle>Set up your wallet</CardTitle>
        <CardDescription>
          {vaultSelected
            ? "HME Vault"
            : mode === "create"
            ? "A new 12-word seed has been generated. Write it down — anyone with the seed can spend your TXC."
            : mode === "import"
              ? "Restore from a 12/24-word BIP39 seed phrase, or import a single WIF private key."
              : "Restore from an encrypted backup file (.json) you previously exported. You'll need the password used at backup time."}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <Tabs value={vaultSelected ? "vault" : mode} onValueChange={(v) => {
          if (v === "vault") {
            setVaultSelected(true);
            setVaultEntry("pair");
            setVaultOpen(true);
          } else if (v === "create" || v === "import" || v === "restore") {
            setVaultSelected(false);
            switchMode(v);
          }
        }}>
          <TabsList className="grid w-full grid-cols-4">
            <TabsTrigger value="create">New seed</TabsTrigger>
            <TabsTrigger value="import">Import</TabsTrigger>
            <TabsTrigger value="restore">Restore</TabsTrigger>
            <TabsTrigger value="vault" className="gap-1"><ScanLine className="h-3.5 w-3.5 shrink-0" /> Vault QR</TabsTrigger>
          </TabsList>

          <TabsContent value="create" className="space-y-4 pt-4">
            <div>
              <Label>Recovery phrase</Label>
              <div className="relative">
                <div className="rounded-md border border-border bg-muted/40 p-4 font-mono text-sm tracking-wide">
                  {showSeed ? mnemonic || "…" : "•••• •••• •••• •••• •••• •••• •••• •••• •••• •••• •••• ••••"}
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  className="absolute right-1 top-1"
                  onClick={() => setShowSeed((s) => !s)}
                >
                  {showSeed ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </Button>
              </div>
              <div className="mt-2 flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={async () => {
                    await copySensitive(mnemonic, 30_000);
                    toast.success("Seed copied — clipboard clears in 30s");
                  }}
                  disabled={!mnemonic}
                >
                  <Copy className="mr-1 h-3 w-3" /> Copy
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => generateMnemonic(128).then(setMnemonic)}
                  disabled={!mnemonic}
                >
                  <RefreshCw className="mr-1 h-3 w-3" /> Regenerate
                </Button>
              </div>
            </div>
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                checked={acknowledged}
                onChange={(e) => setAcknowledged(e.target.checked)}
                className="mt-1"
              />
              <span>I've written down my recovery phrase in a safe place.</span>
            </label>
          </TabsContent>

          <TabsContent value="import" className="space-y-4 pt-4">
            <div>
              <Label htmlFor="import">Seed phrase or WIF private key</Label>
              <Textarea
                id="import"
                rows={4}
                placeholder="word1 word2 word3 … (12/24 words)  —  or  —  V…  (WIF)"
                value={importValue}
                onChange={(e) => setImportValue(e.target.value)}
                className="font-mono text-sm"
              />
              <div className="mt-2">
                <QrScanButton
                  label="Scan QR"
                  title="Scan a seed phrase or WIF QR code"
                  onResult={(text) => {
                    setImportValue(text.replace(/^[a-zA-Z][a-zA-Z0-9+\-.]*:/, "").trim());
                    toast.success("QR scanned");
                  }}
                />
              </div>
            </div>
          </TabsContent>

          <TabsContent value="restore" className="space-y-4 pt-4">
            <div>
              <Label htmlFor="backup-file">Encrypted backup file</Label>
              <Input
                id="backup-file"
                type="file"
                accept="application/json,.json,.txt"
                onChange={(e) => onPickBackup(e.target.files?.[0] ?? null)}
              />
              {restoreFileName && (
                <p className="mt-1 text-xs text-muted-foreground">Loaded: {restoreFileName}</p>
              )}
              <p className="mt-2 text-xs text-muted-foreground">
                Select the <code>txc-wallet-backup-*.json</code> file you saved via Settings → Backup.
                The file is encrypted; nothing leaves your browser.
              </p>
            </div>
          </TabsContent>
          <TabsContent value="vault" className="space-y-3 pt-4">
            <Button className="w-full" onClick={() => { setVaultEntry("pair"); setVaultOpen(true); }}>
              <ScanLine className="mr-2 h-4 w-4" /> Pair a Vault
            </Button>
            <Button variant="outline" className="w-full" onClick={() => { setVaultEntry("home"); setVaultOpen(true); }}>
              <ShieldCheck className="mr-2 h-4 w-4" /> Open linked Vaults
            </Button>
          </TabsContent>
        </Tabs>

        {!vaultSelected && <>
        {mode === "restore" ? (
          <div className="border-t border-border pt-4">
            <Label htmlFor="p1">Backup password</Label>
            <Input
              id="p1"
              type="password"
              value={pass1}
              onChange={(e) => setPass1(e.target.value)}
              placeholder="Password used when this backup was created"
            />
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3 border-t border-border pt-4">
            <div>
              <Label htmlFor="p1">Password (min 12 chars)</Label>
              <Input id="p1" type="password" value={pass1} onChange={(e) => setPass1(e.target.value)} />
            </div>
            <div>
              <Label htmlFor="p2">Confirm password</Label>
              <Input id="p2" type="password" value={pass2} onChange={(e) => setPass2(e.target.value)} />
            </div>
          </div>
        )}

        <Button className="w-full" onClick={save} disabled={busy || (mode === "restore" && !restoreBlob)}>
          {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          {mode === "create" ? "Create wallet" : mode === "import" ? "Import wallet" : "Restore wallet"}
        </Button>
        </>}
        <VaultSignerDialog open={vaultOpen} onOpenChange={setVaultOpen} initialStep={vaultEntry} />

      </CardContent>
    </Card>
  );
}

/* ───────────────────────── Price + network stats ───────────────────────── */

function useTxcPrice(): number | null {
  const [usd, setUsd] = useState<number | null>(null);
  useEffect(() => {
    let alive = true;
    const tick = async () => {
      const p = await fetchTxcPrice();
      if (alive) setUsd(p?.USD ?? null);
    };
    tick();
    const id = setInterval(tick, 60_000);
    return () => { alive = false; clearInterval(id); };
  }, []);
  return usd;
}

function useNetworkStats(): { tip: number | null; feeRate: number | null } {
  const [tip, setTip] = useState<number | null>(null);
  const [feeRate, setFeeRate] = useState<number | null>(null);
  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const [h, r] = await Promise.all([esplora.tipHeight(), esplora.feeRates()]);
        if (!alive) return;
        setTip(typeof h === "number" ? h : Number(h));
        setFeeRate(Math.max(r.halfHourFee ?? r.hourFee ?? 2, 1));
      } catch {/* keep prior values */}
    };
    tick();
    const id = setInterval(tick, 30_000);
    return () => { alive = false; clearInterval(id); };
  }, []);
  return { tip, feeRate };
}

function StatTile({
  icon, label, value, sub,
}: { icon: ReactNode; label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="rounded-md border border-border bg-card/50 p-3">
      <div className="flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
        {icon} {label}
      </div>
      <div className="mt-1 text-lg font-semibold leading-tight tabular-nums">{value}</div>
      {sub && <div className="text-[11px] text-muted-foreground leading-tight">{sub}</div>}
    </div>
  );
}

function NetworkStatsCard({ accountCount, importedCount }: { accountCount: number; importedCount: number }) {
  const usd = useTxcPrice();
  const { tip, feeRate } = useNetworkStats();
  const seedCount = Math.max(0, accountCount - importedCount);
  return (
    <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
      <StatTile
        icon={<DollarSign className="h-3 w-3" />}
        label="TXC price"
        value={usd != null ? formatUsd(usd) : "—"}
        sub="per TXC"
      />
      <StatTile
        icon={<Hash className="h-3 w-3" />}
        label="Block height"
        value={tip != null ? tip.toLocaleString() : "—"}
        sub="network tip"
      />
      <StatTile
        icon={<Gauge className="h-3 w-3" />}
        label="Fee rate"
        value={feeRate != null ? feeRate : "—"}
        sub="sat/vB"
      />
      <StatTile
        icon={<Activity className="h-3 w-3" />}
        label="Addresses"
        value={accountCount}
        sub={`${seedCount} seed · ${importedCount} imported`}
      />
    </div>
  );
}

/* ───────────────────────── Main wallet ───────────────────────── */



function WalletScreen({
  session,
  onAddDerived,
  onImportMore,
  onImportWifBulk,
  onChangePassphrase,
  onDownloadBackup,
  onRevealWif,
  onRevealXpubs,
  onBrowsePath,
  onRenameAccount,
  onRenameWallet,
  onScanHd,
}: {
  session: WalletSession;
  onAddDerived: (passphrase: string, type: AddressType) => Promise<void>;
  onImportMore: (passphrase: string, value: string, label?: string) => Promise<void>;
  onImportWifBulk: (passphrase: string, items: { wif: string; label?: string }[]) => Promise<number>;
  onChangePassphrase: (current: string, next: string) => Promise<void>;
  onDownloadBackup: () => void;
  onRevealWif: (passphrase: string, address: string) => Promise<string>;
  onRevealXpubs: (passphrase: string) => Promise<{ label: string; legacy: string; segwit: string }[]>;
  onBrowsePath: BrowsePath;
  onRenameAccount: (address: string, newLabel: string) => void;
  onRenameWallet: (seedKey: string, name: string) => void;
  onScanHd: (passphrase: string) => Promise<HdScanSummary>;
}) {
  const { accounts, hasMnemonic } = session;
  const [activeIdx, setActiveIdx] = useState(0);
  const [addOpen, setAddOpen] = useState(false);
  const [addType, setAddType] = useState<AddressType>("legacy");
  const [addPass, setAddPass] = useState("");
  const [addBusy, setAddBusy] = useState(false);

  const [importOpen, setImportOpen] = useState(false);
  const [impPass, setImpPass] = useState("");
  const [impValue, setImpValue] = useState("");
  const [impLabel, setImpLabel] = useState("");
  const [impBusy, setImpBusy] = useState(false);

  // HD scan dialog state.
  const [hdScanOpen, setHdScanOpen] = useState(false);
  const [hdScanPass, setHdScanPass] = useState("");
  const [hdScanBusy, setHdScanBusy] = useState(false);
  const [hdScanResult, setHdScanResult] = useState<HdScanSummary | null>(null);

  const handleHdScan = async () => {
    setHdScanBusy(true);
    try {
      const summary = await onScanHd(hdScanPass);
      setHdScanResult(summary);
      setHdScanPass("");
      const newCount = summary.seeds.reduce(
        (n, s) => n + s.legacy.external.length + s.segwit.external.length,
        0,
      );
      toast.success(`Scan complete — found ${newCount} used external address${newCount === 1 ? "" : "es"}`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "HD scan failed");
    } finally {
      setHdScanBusy(false);
    }
  };

  const [mobileListOpen, setMobileListOpen] = useState(false);
  const [sweepOpen, setSweepOpen] = useState(false);
  const [contactsOpen, setContactsOpen] = useState(false);
  const [watchOpen, setWatchOpen] = useState(false);
  const [vaultOpen, setVaultOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [pathOpen, setPathOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<"backup" | "passphrase" | "reveal" | "xpub" | "tokens">("backup");
  const [settingsAddress, setSettingsAddress] = useState<string | undefined>(undefined);
  const [renamingAddress, setRenamingAddress] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");

  const openReveal = useCallback((address: string) => {
    setSettingsAddress(address);
    setSettingsTab("reveal");
    setSettingsOpen(true);
  }, []);

  const ownLabelByAddress = useMemo(() => {
    const m = new Map<string, string>();
    for (const a of accounts) m.set(a.address, a.label);
    return m;
  }, [accounts]);

  const [archived, setArchivedState] = useState<Set<string>>(() => loadArchived());
  const [showArchived, setShowArchived] = useState(false);
  const [order, setOrder] = useState<string[]>(() => loadOrder());
  const [dragAddr, setDragAddr] = useState<string | null>(null);
  const [dragOverAddr, setDragOverAddr] = useState<string | null>(null);

  const orderedAccounts = useMemo(() => applyOrder(accounts, order), [accounts, order]);
  const pathSeeds = useMemo(() => {
    const names = loadWalletNames();
    const seeds = new Map<string, string>();
    for (const account of accounts) {
      if (!account.seedKey || account.seedKey.startsWith("wif:")) continue;
      if (!seeds.has(account.seedKey)) seeds.set(account.seedKey, names[account.seedKey] ?? (account.seedKey === "primary" ? "Primary Wallet" : account.label.replace(/\s+(sw)?#\d+$/, "")));
    }
    return [...seeds].map(([key, label]) => ({ key, label }));
  }, [accounts]);

  // "Show individual HD addresses" toggle. Off = aggregate HD rows per seed.
  const [showIndividualHd, setShowIndividualHd] = useState<boolean>(() => loadShowIndividualHd());

  const rowsForList = useMemo(
    () => buildAggregateRows(orderedAccounts, showIndividualHd),
    [orderedAccounts, showIndividualHd],
  );

  const visibleAccounts = useMemo(
    () => (showArchived ? rowsForList : rowsForList.filter((a) => !archived.has(a.address))),
    [rowsForList, archived, showArchived],
  );
  const archivedCount = useMemo(
    () => accounts.reduce((n, a) => n + (archived.has(a.address) ? 1 : 0), 0),
    [accounts, archived],
  );

  const reorder = useCallback((fromAddr: string, toAddr: string) => {
    if (fromAddr === toAddr) return;
    // Build full ordering from current ordered accounts so unknowns get placed too.
    const current = orderedAccounts.map((a) => a.address);
    const from = current.indexOf(fromAddr);
    const to = current.indexOf(toAddr);
    if (from < 0 || to < 0) return;
    const next = [...current];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    setOrder(next);
    saveOrder(next);
    // Keep the active account selected after reorder.
    const activeAddr = visibleAccounts[activeIdx]?.address;
    if (activeAddr) {
      const nextVisible = (showArchived ? next : next.filter((a) => !archived.has(a)));
      const newIdx = nextVisible.indexOf(activeAddr);
      if (newIdx >= 0) setActiveIdx(newIdx);
    }
  }, [orderedAccounts, visibleAccounts, activeIdx, archived, showArchived]);

  const toggleArchive = (address: string) => {
    const next = persistArchived(address, !archived.has(address));
    setArchivedState(new Set(next));
  };

  useEffect(() => {
    setActiveIdx((idx) => Math.min(idx, Math.max(0, visibleAccounts.length - 1)));
  }, [visibleAccounts.length]);

  const handleAdd = async () => {
    setAddBusy(true);
    try {
      await onAddDerived(addPass, addType);
      toast.success(`${addType === "segwit" ? "SegWit" : "Legacy"} account added`);
      setAddOpen(false);
      setAddPass("");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to add account");
    } finally {
      setAddBusy(false);
    }
  };


  const handleImport = async () => {
    setImpBusy(true);
    try {
      await onImportMore(impPass, impValue, impLabel || undefined);
      toast.success("Imported");
      setImportOpen(false);
      setImpPass(""); setImpValue(""); setImpLabel("");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Import failed");
    } finally {
      setImpBusy(false);
    }
  };

  if (accounts.length === 0) {
    return (
      <div className="flex items-center justify-center py-16 text-muted-foreground">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Deriving keys…
      </div>
    );
  }

  const active = visibleAccounts[activeIdx] ?? visibleAccounts[0];

  const accountList = (
    <div className="space-y-1">
      {visibleAccounts.map((a, i) => {
        const isArchived = archived.has(a.address);
        const isDragOver = dragOverAddr === a.address && dragAddr && dragAddr !== a.address;
        const isDragging = dragAddr === a.address;
        return (
          <div
            key={a.address + i}
            draggable
            onDragStart={(e) => {
              setDragAddr(a.address);
              e.dataTransfer.effectAllowed = "move";
              try { e.dataTransfer.setData("text/plain", a.address); } catch { /* noop */ }
            }}
            onDragOver={(e) => {
              e.preventDefault();
              e.dataTransfer.dropEffect = "move";
              if (dragOverAddr !== a.address) setDragOverAddr(a.address);
            }}
            onDragLeave={() => {
              if (dragOverAddr === a.address) setDragOverAddr(null);
            }}
            onDrop={(e) => {
              e.preventDefault();
              const from = dragAddr ?? e.dataTransfer.getData("text/plain");
              if (from) reorder(from, a.address);
              setDragAddr(null);
              setDragOverAddr(null);
            }}
            onDragEnd={() => { setDragAddr(null); setDragOverAddr(null); }}
            className={`group relative rounded-md border transition ${
              i === activeIdx
                ? "border-primary bg-primary/5"
                : "border-border hover:border-foreground/30"
            } ${isArchived ? "opacity-60" : ""} ${isDragging ? "opacity-40" : ""} ${
              isDragOver ? "ring-2 ring-primary/60" : ""
            }`}
          >
            <span
              className="absolute left-1 top-1/2 -translate-y-1/2 cursor-grab text-muted-foreground opacity-0 transition group-hover:opacity-100 active:cursor-grabbing"
              title="Drag to reorder"
              aria-hidden
            >
              <GripVertical className="h-3.5 w-3.5" />
            </span>
            <button
              type="button"
              onClick={() => { setActiveIdx(i); setMobileListOpen(false); }}
              className="w-full pl-5 pr-9 py-2 text-left"
            >
              <div className="flex items-center justify-between text-xs gap-2">
                {renamingAddress === a.address ? (
                  <input
                    type="text"
                    value={renameValue}
                    onChange={(e) => setRenameValue(e.target.value)}
                    onBlur={() => {
                      const v = renameValue.trim();
                      if (v && v !== a.label) {
                        // Aggregate HD rows rename the whole wallet (all
                        // derived addresses); individual rows rename just
                        // that address.
                        if (isAggregate(a) && a.seedKey) onRenameWallet(a.seedKey, v);
                        else onRenameAccount(a.address, v);
                      }
                      setRenamingAddress(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        (e.target as HTMLInputElement).blur();
                      } else if (e.key === "Escape") {
                        setRenamingAddress(null);
                      }
                    }}
                    autoFocus
                    className="min-w-0 flex-1 rounded border border-primary bg-background px-1 py-0.5 text-xs font-medium outline-none"
                  />
                ) : (
                  <span
                    className="font-medium truncate cursor-pointer select-none"
                    onDoubleClick={() => {
                      setRenameValue(a.label);
                      setRenamingAddress(a.address);
                    }}
                    title={isAggregate(a) ? "Double-click to rename wallet" : "Double-click to rename address"}
                  >
                    {a.label}
                  </span>
                )}
                <div className="flex items-center gap-1 shrink-0">
                  {isAggregate(a) ? (
                    <Badge variant="outline" className="border-primary/40 text-primary">
                      HD · {a.hdGroup.addresses.length}
                    </Badge>
                  ) : (
                    <Badge
                      variant="outline"
                      className={a.type === "segwit"
                        ? "border-emerald-500/40 text-emerald-600 dark:text-emerald-400"
                        : "border-amber-500/40 text-amber-700 dark:text-amber-400"}
                    >
                      {a.type === "segwit" ? "SegWit" : "Legacy"}
                    </Badge>
                  )}
                  {a.index === -1 && <Badge variant="secondary">WIF</Badge>}
                </div>
              </div>
              <div className="mt-1 truncate font-mono text-[11px] text-muted-foreground">
                {isAggregate(a)
                  ? `${a.hdGroup.addresses.length} addresses across legacy + segwit`
                  : a.address}
              </div>
            </button>
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); toggleArchive(a.address); }}
              title={isArchived ? "Unarchive (show in main list)" : "Archive (hide from main list)"}
              className="absolute right-1.5 top-1.5 rounded p-1 text-muted-foreground opacity-0 transition hover:bg-muted hover:text-foreground group-hover:opacity-100 focus:opacity-100"
            >
              {isArchived ? <ArchiveRestore className="h-3.5 w-3.5" /> : <Archive className="h-3.5 w-3.5" />}
            </button>
          </div>
        );
      })}
      {visibleAccounts.length === 0 && (
        <p className="rounded-md border border-dashed border-border p-3 text-center text-xs text-muted-foreground">
          All accounts are archived.
        </p>
      )}
    </div>
  );

  const sidebarControls = (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">
          {showIndividualHd ? "Addresses" : "Wallets"} ({visibleAccounts.length}
          {archivedCount > 0 && (
            <span className="text-muted-foreground"> · {archivedCount} archived</span>
          )}
          )
        </h2>
      </div>

      <button
        type="button"
        onClick={() => {
          const next = !showIndividualHd;
          setShowIndividualHd(next);
          saveShowIndividualHd(next);
        }}
        className="flex w-full items-center justify-center gap-1.5 rounded-md border border-dashed border-border px-2 py-1 text-[11px] text-muted-foreground transition hover:border-foreground/30 hover:text-foreground"
        title={showIndividualHd ? "Group HD seeds into one wallet row each" : "Reveal every derived address as its own row"}
      >
        {showIndividualHd ? "Collapse to HD wallets" : "Show individual addresses"}
      </button>

      {archivedCount > 0 && (
        <button
          type="button"
          onClick={() => setShowArchived((s) => !s)}
          className="flex w-full items-center justify-center gap-1.5 rounded-md border border-dashed border-border px-2 py-1 text-[11px] text-muted-foreground transition hover:border-foreground/30 hover:text-foreground"
        >
          {showArchived ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
          {showArchived ? "Hide archived" : `Show ${archivedCount} archived`}
        </button>
      )}
      {addOpen && (
        <div className="space-y-2 rounded-md border border-border bg-muted/30 p-3">
          <Label htmlFor="addpass" className="text-xs">
            Re-enter password to derive next {addType === "segwit" ? "SegWit (txc1q…)" : "Legacy (T…)"} address
          </Label>
          <Input
            id="addpass"
            type="password"
            value={addPass}
            onChange={(e) => setAddPass(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && addPass && handleAdd()}
            autoFocus
          />
          <div className="flex gap-2">
            <Button size="sm" className="flex-1" disabled={addBusy || !addPass} onClick={handleAdd}>
              {addBusy && <Loader2 className="mr-1 h-3 w-3 animate-spin" />} Derive
            </Button>
            <Button size="sm" variant="ghost" onClick={() => { setAddOpen(false); setAddPass(""); }}>Cancel</Button>
          </div>
        </div>
      )}
      {importOpen && (
        <div className="space-y-2 rounded-md border border-border bg-muted/30 p-3">
          <Label className="text-xs">Import another seed phrase or WIF</Label>
          <Textarea
            rows={3}
            placeholder="12/24 words OR a single WIF key"
            value={impValue}
            onChange={(e) => setImpValue(e.target.value)}
            className="font-mono text-xs"
          />
          <Input
            placeholder="Label (optional)"
            value={impLabel}
            onChange={(e) => setImpLabel(e.target.value)}
          />
          <Input
            type="password"
            placeholder="Vault password"
            value={impPass}
            onChange={(e) => setImpPass(e.target.value)}
          />
          <div className="flex gap-2">
            <Button size="sm" className="flex-1" disabled={impBusy || !impPass || !impValue} onClick={handleImport}>
              {impBusy && <Loader2 className="mr-1 h-3 w-3 animate-spin" />} Import
            </Button>
            <Button size="sm" variant="ghost" onClick={() => { setImportOpen(false); setImpPass(""); setImpValue(""); setImpLabel(""); }}>Cancel</Button>
          </div>
        </div>
      )}
      {accountList}
    </div>
  );

  const importedCount = accounts.filter((a) => a.index === -1).length;

  return (
    <>
      <NetworkStatsCard accountCount={accounts.length} importedCount={importedCount} />
      <div className="mb-6 flex flex-wrap items-stretch gap-2">
        <div className="grid flex-1 grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        <button
          type="button"
          onClick={() => { setAddType("legacy"); setAddOpen(true); setImportOpen(false); }}
          className="flex items-center justify-center gap-1.5 rounded-md border border-dashed border-border bg-muted/20 px-2 py-1.5 text-xs font-medium text-muted-foreground transition hover:border-foreground/40 hover:bg-muted/40 hover:text-foreground"
          title="Derive next Legacy (T…) address from your seed"
        >
          <Plus className="h-3.5 w-3.5 shrink-0" /> <span className="truncate">Add Legacy</span>
        </button>
        <button
          type="button"
          onClick={() => { setAddType("segwit"); setAddOpen(true); setImportOpen(false); }}
          className="flex items-center justify-center gap-1.5 rounded-md border border-dashed border-border bg-muted/20 px-2 py-1.5 text-xs font-medium text-muted-foreground transition hover:border-foreground/40 hover:bg-muted/40 hover:text-foreground"
          title="Derive next SegWit (txc1q…) address from your seed"
        >
          <Plus className="h-3.5 w-3.5 shrink-0" /> <span className="truncate">Add SegWit</span>
        </button>
        <button
          type="button"
          onClick={() => { setImportOpen((o) => !o); setAddOpen(false); }}
          className="flex items-center justify-center gap-1.5 rounded-md border border-dashed border-border bg-muted/20 px-2 py-1.5 text-xs font-medium text-muted-foreground transition hover:border-foreground/40 hover:bg-muted/40 hover:text-foreground"
          title="Import another seed or WIF"
        >
          <KeyRound className="h-3.5 w-3.5 shrink-0" /> <span className="truncate">Import Seed/WIF</span>
        </button>
        <button
          type="button"
          onClick={() => setWatchOpen(true)}
          className="flex items-center justify-center gap-1.5 rounded-md border border-dashed border-border bg-muted/20 px-2 py-1.5 text-xs font-medium text-muted-foreground transition hover:border-foreground/40 hover:bg-muted/40 hover:text-foreground"
          title="Watch-only: scan a coin QR or enter a 6-character Asset ID"
        >
          <Eye className="h-3.5 w-3.5 shrink-0" /> <span className="truncate">Watch-Only</span>
        </button>
        <button
          type="button"
          onClick={() => setContactsOpen(true)}
          className="flex items-center justify-center gap-1.5 rounded-md border border-dashed border-border bg-muted/20 px-2 py-1.5 text-xs font-medium text-muted-foreground transition hover:border-foreground/40 hover:bg-muted/40 hover:text-foreground"
          title="Address book"
        >
          <BookUser className="h-3.5 w-3.5 shrink-0" /> <span className="truncate">Address Book</span>
        </button>
        <button
          type="button"
          onClick={() => setVaultOpen(true)}
          className="flex items-center justify-center gap-1.5 rounded-md border border-dashed border-border bg-muted/20 px-2 py-1.5 text-xs font-medium text-muted-foreground transition hover:border-foreground/40 hover:bg-muted/40 hover:text-foreground"
          title="Sign payments offline with HME Vault by QR"
        >
          <ShieldCheck className="h-3.5 w-3.5 shrink-0" /> <span className="truncate">Add Vault</span>
        </button>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {pathSeeds.length > 0 && <Button size="sm" variant="ghost" aria-label="Browse derivation path" title="Browse derivation path" onClick={() => setPathOpen(true)}><Search className="h-4 w-4" /></Button>}
          {hasMnemonic && (
            <Button size="sm" variant="ghost" title="Scan HD addresses — find every address ever used on this seed" onClick={() => { setHdScanResult(null); setHdScanOpen(true); }}>
              <RefreshCw className="h-4 w-4" />
            </Button>
          )}
          <Button size="sm" variant="ghost" title="Restore & sweep old wallet backup" onClick={() => setSweepOpen(true)}>
            <Download className="h-4 w-4" />
          </Button>
          <Button size="sm" variant="ghost" title="Backup, password & keys" onClick={() => setSettingsOpen(true)}>
            <Settings className="h-4 w-4" />
          </Button>
        </div>
      </div>

      <div className="grid gap-6 md:grid-cols-[260px_1fr]">
      {/* Mobile: collapsible account switcher */}
      <div className="md:hidden">
        <button
          className="flex w-full items-center justify-between rounded-md border border-border bg-card px-3 py-3"
          onClick={() => setMobileListOpen((o) => !o)}
        >
          <div className="min-w-0 text-left">
            <div className="text-xs text-muted-foreground">Active account</div>
            <div className="truncate text-sm font-medium">{active?.label ?? "—"}</div>
            <div className="truncate font-mono text-[11px] text-muted-foreground">{active?.address ?? "No visible accounts"}</div>
          </div>
          <ChevronDown className={`h-4 w-4 shrink-0 transition ${mobileListOpen ? "rotate-180" : ""}`} />
        </button>
        {mobileListOpen && (
          <div className="mt-2 rounded-md border border-border bg-card p-3">
            {sidebarControls}
          </div>
        )}
      </div>
      {/* Desktop sidebar */}
      <aside className="hidden md:block">{sidebarControls}</aside>

      <section className="min-w-0">
        {active ? (
          isAggregate(active) ? (
            <HdGroupPanel
              key={`hd:${active.seedKey}`}
              group={active.hdGroup}
              ownLabelByAddress={ownLabelByAddress}
              onSelectAddress={(address) => {
                // Drill into a member address: flip the toggle on temporarily
                // by selecting the individual account directly. Find the
                // account in the FULL accounts list, not visibleAccounts
                // (which might only show the aggregate row).
                setShowIndividualHd(true);
                saveShowIndividualHd(true);
                setTimeout(() => {
                  // After re-render, visibleAccounts contains the individuals.
                  const idx = accounts.findIndex((a) => a.address === address);
                  if (idx >= 0) {
                    const visIdx = applyOrder(accounts, order).findIndex((a) => a.address === address);
                    if (visIdx >= 0) setActiveIdx(visIdx);
                  }
                }, 0);
              }}
            />
          ) : (
            <AccountPanel
              key={active.address}
              account={active}
              ownLabelByAddress={ownLabelByAddress}
              allAccounts={accounts}
              onReveal={openReveal}
              onSelectAccount={(address) => {
                const idx = visibleAccounts.findIndex((a) => a.address === address);
                if (idx >= 0) setActiveIdx(idx);
              }}
            />
          )
        ) : (
          <div className="rounded-md border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
            All accounts are archived. Click <span className="font-medium">Show archived</span> in the sidebar to bring them back.
          </div>
        )}
      </section>

      <SweepDialog
        open={sweepOpen}
        onOpenChange={setSweepOpen}
        destination={accounts[0].address}
        destinationLabel={accounts[0].label}
        onImportWifBulk={onImportWifBulk}
      />
      <ContactsDialog
        open={contactsOpen}
        onOpenChange={setContactsOpen}
        ownLabelByAddress={ownLabelByAddress}
      />
      <WatchOnlyDialog open={watchOpen} onOpenChange={setWatchOpen} />
      <VaultSignerDialog open={vaultOpen} onOpenChange={setVaultOpen} />
      <DerivationPathDialog open={pathOpen} onOpenChange={setPathOpen} seeds={pathSeeds} initialSeed={active?.seedKey} onBrowse={onBrowsePath} />
      <SettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        accounts={accounts}
        onChangePassphrase={onChangePassphrase}
        onDownloadBackup={onDownloadBackup}
        onRevealWif={onRevealWif}
        onRevealXpubs={onRevealXpubs}
        initialTab={settingsTab}
        initialAddress={settingsAddress}
      />
      <HdScanDialog
        open={hdScanOpen}
        onOpenChange={(o) => { setHdScanOpen(o); if (!o) { setHdScanResult(null); setHdScanPass(""); } }}
        pass={hdScanPass}
        setPass={setHdScanPass}
        busy={hdScanBusy}
        result={hdScanResult}
        onRun={handleHdScan}
      />
    </div>
    </>
  );
}


/* ───────────────────────── HD scan dialog ───────────────────────── */

function HdScanDialog({
  open,
  onOpenChange,
  pass,
  setPass,
  busy,
  result,
  onRun,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  pass: string;
  setPass: (v: string) => void;
  busy: boolean;
  result: HdScanSummary | null;
  onRun: () => void;
}) {
  const sumBranch = (entries: { confirmedSats: number }[]) =>
    entries.reduce((m, a) => m + a.confirmedSats, 0);
  const totalExternal = result?.seeds.reduce(
    (n, s) =>
      n +
      sumBranch(s.legacy.external) +
      sumBranch(s.segwit.external) +
      s.foreign.reduce((m, f) => m + sumBranch(f.external), 0),
    0,
  ) ?? 0;
  const totalInternal = result?.seeds.reduce(
    (n, s) =>
      n +
      sumBranch(s.legacy.internal) +
      sumBranch(s.segwit.internal) +
      s.foreign.reduce((m, f) => m + sumBranch(f.internal), 0),
    0,
  ) ?? 0;
  const totalConfirmed = totalExternal + totalInternal;


  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Scan HD addresses</DialogTitle>
          <DialogDescription>
            Walks every seed in this vault and asks the explorer which derived addresses have on-chain
            activity (BIP44 gap-limit of 20). It also probes common derivation paths other wallets use with the
            same seed (different coin types and account indexes) and adopts any that hold history. Used external
            addresses get added to your account list automatically.
            Change-branch (internal) addresses with activity are added too, so their balances count and can be spent.
          </DialogDescription>
        </DialogHeader>

        {!result && (
          <div className="space-y-3">
            <Label htmlFor="hdscanpass" className="text-xs">Vault password</Label>
            <Input
              id="hdscanpass"
              type="password"
              value={pass}
              onChange={(e) => setPass(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && pass && !busy && onRun()}
              autoFocus
            />
            <p className="text-[11px] text-muted-foreground">
              The scan makes one HTTP request per probed address: the native paths plus a quick peek at ~26 alternate
            derivation paths. It can take a minute.
            </p>
          </div>
        )}

        {result && (
          <div className="max-h-[60vh] space-y-4 overflow-y-auto">
            <div className="rounded-md border border-border bg-muted/30 p-3 text-xs space-y-1">
              <div>
                Total confirmed found: <span className="font-mono">{formatTxc(totalConfirmed)}</span>
              </div>
              <div className="text-muted-foreground">
                Receive branch (/0): <span className="font-mono">{formatTxc(totalExternal)}</span>
                {" · "}
                Change branch (/1): <span className="font-mono">{formatTxc(totalInternal)}</span>
              </div>
              <div className="text-muted-foreground">
                Both branches are derived into your account list, so all of this is spendable.
              </div>
            </div>

            {result.seeds.map((s, idx) => (
              <div key={idx} className="space-y-2">
                <div className="text-sm font-semibold">{s.seedLabel}</div>
                <HdBranchTable label="Legacy external (/0)" entries={s.legacy.external} />
                <HdBranchTable label="Legacy change (/1)" entries={s.legacy.internal} dim />
                <HdBranchTable label="SegWit external (/0)" entries={s.segwit.external} />
                <HdBranchTable label="SegWit change (/1)" entries={s.segwit.internal} dim />
                {s.foreign.map((f) => (
                  <div key={f.candidate.base} className="space-y-2 rounded-md border border-primary/40 p-2">
                    <div className="text-xs font-semibold text-primary">
                      Other wallet path found: {f.candidate.label}{" "}
                      <span className="font-mono text-[10px] text-muted-foreground">{f.candidate.base}</span>
                    </div>
                    <HdBranchTable label={`${f.candidate.base}/0 (receive)`} entries={f.external} />
                    <HdBranchTable label={`${f.candidate.base}/1 (change)`} entries={f.internal} dim />
                  </div>
                ))}
              </div>
            ))}
          </div>
        )}

        <DialogFooter className="gap-2">
          {!result ? (
            <>
              <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button size="sm" disabled={busy || !pass} onClick={onRun}>
                {busy && <Loader2 className="mr-1 h-3 w-3 animate-spin" />}
                {busy ? "Scanning…" : "Scan"}
              </Button>
            </>
          ) : (
            <Button size="sm" onClick={() => onOpenChange(false)}>Done</Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function HdBranchTable({ label, entries, dim }: { label: string; entries: HdDiscoveryResult["external"]; dim?: boolean }) {
  if (entries.length === 0) {
    return (
      <div className="text-[11px] text-muted-foreground">
        <span className="font-medium">{label}:</span> none with activity
      </div>
    );
  }
  return (
    <div className={dim ? "opacity-70" : ""}>
      <div className="mb-1 text-[11px] font-medium text-muted-foreground">{label}</div>
      <div className="rounded-md border border-border">
        {entries.map((a) => (
          <div key={a.address} className="flex items-center justify-between gap-2 border-b border-border/60 px-2 py-1.5 text-[11px] last:border-b-0">
            <div className="min-w-0">
              <div className="font-mono text-foreground truncate">{a.address}</div>
              <div className="text-muted-foreground">index {a.index} · {a.txCount} tx</div>
            </div>
            <div className="shrink-0 text-right font-mono tabular-nums">
              <div>{formatTxc(a.confirmedSats)}</div>
              {a.unconfirmedSats > 0 && (
                <div className="text-amber-500">+{formatTxc(a.unconfirmedSats)} pending</div>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}


/* ───────────────────────── Account panel ───────────────────────── */

function AccountPanel({
  account,
  ownLabelByAddress,
  allAccounts,
  onReveal,
  onSelectAccount,
}: {
  account: AccountKey;
  ownLabelByAddress: Map<string, string>;
  allAccounts: AccountKey[];
  onReveal: (address: string) => void;
  onSelectAccount: (address: string) => void;
}) {
  const [balance, setBalance] = useState<{ confirmed: number; unconfirmed: number; total: number } | null>(null);
  const [info, setInfo] = useState<AddressInfo | null>(null);
  const [txs, setTxs] = useState<Tx[] | null>(null);
  const [loading, setLoading] = useState(true);
  const usd = useTxcPrice();
  const [counterpart, setCounterpart] = useState<{ type: AddressType; address: string } | null>(null);
  const hasDataRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    counterpartAddress(account)
      .then((c) => { if (!cancelled) setCounterpart(c); })
      .catch(() => { if (!cancelled) setCounterpart(null); });
    return () => { cancelled = true; };
  }, [account]);

  const counterpartAccount = counterpart
    ? allAccounts.find((a) => a.address === counterpart.address)
    : undefined;

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [next, history] = await Promise.all([
        esplora.addressInfo(account.address),
        esplora.addressTxs(account.address),
      ]);
      setInfo(next);
      setBalance(addressBalanceSats(next));
      setTxs(history);
      hasDataRef.current = true;
    } catch (e) {
      devError(e);
      // Only bother the user when we have nothing on screen yet — background
      // refreshes that hit an explorer blip just keep the last good data.
      if (!hasDataRef.current) {
        toast.error("Explorer unreachable — retrying automatically");
      }
    } finally {
      setLoading(false);
    }
  }, [account.address]);

  useEffect(() => {
    refresh();
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      // Slow down to 2min when tab is hidden to avoid rate limits.
      const delay = typeof document !== "undefined" && document.hidden ? 120_000 : 30_000;
      timer = setTimeout(async () => {
        await refresh();
        schedule();
      }, delay);
    };
    schedule();
    const onVis = () => {
      if (typeof document !== "undefined" && !document.hidden) {
        clearTimeout(timer);
        refresh();
        schedule();
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [refresh]);

  const otherTypeLabel = counterpart?.type === "segwit" ? "SegWit" : "Legacy";

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between gap-2">
            <CardDescription>Balance</CardDescription>
            <div className="flex items-center gap-0.5">
              <Button
                size="sm"
                variant="ghost"
                className="h-7 w-7 p-0"
                title="Copy address"
                onClick={async () => {
                  await navigator.clipboard.writeText(account.address);
                  toast.success("Address copied");
                }}
              >
                <Copy className="h-3.5 w-3.5" />
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="h-7 w-7 p-0"
                title="View address on mempool.texitcoin.org"
                asChild
              >
                <a href={TXC_EXPLORER_ADDR(account.address)} target="_blank" rel="noreferrer">
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              </Button>
              <Popover>
                <PopoverTrigger asChild>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 w-7 p-0"
                    title={`Show ${otherTypeLabel} counterpart address`}
                  >
                    <ArrowLeftRight className="h-3.5 w-3.5" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-80 p-3 text-xs" align="end">
                  <div className="mb-2 flex items-center gap-2">
                    <Badge
                      variant="outline"
                      className={counterpart?.type === "segwit"
                        ? "border-emerald-500/40 text-emerald-600 dark:text-emerald-400"
                        : "border-amber-500/40 text-amber-700 dark:text-amber-400"}
                    >
                      {otherTypeLabel} counterpart
                    </Badge>
                  </div>
                  <p className="mb-2 text-muted-foreground">
                    Same private key, {otherTypeLabel.toLowerCase()} script type.
                  </p>
                  {counterpart ? (
                    <>
                      <div className="break-all rounded bg-muted/40 p-2 font-mono text-[11px]">
                        {counterpart.address}
                      </div>
                      <div className="mt-2 flex flex-wrap gap-1">
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 text-xs"
                          onClick={async () => {
                            await navigator.clipboard.writeText(counterpart.address);
                            toast.success("Address copied");
                          }}
                        >
                          <Copy className="mr-1 h-3 w-3" /> Copy
                        </Button>
                        <Button size="sm" variant="outline" className="h-7 text-xs" asChild>
                          <a href={TXC_EXPLORER_ADDR(counterpart.address)} target="_blank" rel="noreferrer">
                            <ExternalLink className="mr-1 h-3 w-3" /> Explorer
                          </a>
                        </Button>
                        {counterpartAccount ? (
                          <Button
                            size="sm"
                            className="h-7 text-xs"
                            onClick={() => onSelectAccount(counterpart.address)}
                          >
                            Switch to {counterpartAccount.label}
                          </Button>
                        ) : (
                          <span className="self-center text-[10px] text-muted-foreground">
                            Not in your wallet — derive from sidebar (+{otherTypeLabel === "SegWit" ? "SW" : "L"}) to add.
                          </span>
                        )}
                      </div>
                    </>
                  ) : (
                    <p className="text-muted-foreground">Computing…</p>
                  )}
                </PopoverContent>
              </Popover>
              <Button
                size="sm"
                variant="ghost"
                className="h-7 w-7 p-0"
                title="Reveal private key (WIF)"
                onClick={() => onReveal(account.address)}
              >
                <Key className="h-3.5 w-3.5" />
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="h-7 w-7 p-0"
                title="Refresh balance"
                onClick={refresh}
                disabled={loading}
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
              </Button>
            </div>
          </div>
          <CardTitle className="text-4xl font-semibold tracking-tight tabular-nums">
            {balance ? satsToTxcShort(balance.total) : "—"}{" "}
            <span className="text-base font-normal text-muted-foreground">TXC</span>
            {balance && usd != null && (
              <span className="ml-2 align-middle text-base font-normal text-muted-foreground">
                ≈ {formatUsd(satsToUsd(balance.total, usd) ?? 0)}
              </span>
            )}
          </CardTitle>
          {balance && balance.unconfirmed !== 0 && (
            <p className="text-xs text-muted-foreground">
              {satsToTxc(balance.confirmed)} confirmed · {satsToTxc(balance.unconfirmed)} pending
            </p>
          )}
        </CardHeader>
        {info && (
          <CardContent className="pt-0">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <StatTile
                icon={<ArrowDownLeft className="h-3 w-3 text-emerald-500" />}
                label="Received tx"
                value={info.chain_stats.funded_txo_count.toLocaleString()}
              />
              <StatTile
                icon={<ArrowUpRight className="h-3 w-3 text-rose-500" />}
                label="Sent tx"
                value={info.chain_stats.spent_txo_count.toLocaleString()}
              />
              <StatTile
                icon={<ArrowDownLeft className="h-3 w-3 text-emerald-500" />}
                label="Total received"
                value={`${satsToTxcShort(info.chain_stats.funded_txo_sum)} TXC`}
                sub={usd != null ? formatUsd(satsToUsd(info.chain_stats.funded_txo_sum, usd) ?? 0) : undefined}
              />
              <StatTile
                icon={<ArrowUpRight className="h-3 w-3 text-rose-500" />}
                label="Total sent"
                value={`${satsToTxcShort(info.chain_stats.spent_txo_sum)} TXC`}
                sub={usd != null ? formatUsd(satsToUsd(info.chain_stats.spent_txo_sum, usd) ?? 0) : undefined}
              />
            </div>
          </CardContent>
        )}
      </Card>

      <TokenSection account={account} />

      <Tabs defaultValue="receive">
        <TabsList className="grid w-full grid-cols-4">
          <TabsTrigger value="receive"><QrCode className="mr-1 h-4 w-4" /><span className="hidden sm:inline">Receive</span></TabsTrigger>
          <TabsTrigger value="send"><Send className="mr-1 h-4 w-4" /><span className="hidden sm:inline">Send</span></TabsTrigger>
          <TabsTrigger value="sign"><FileSignature className="mr-1 h-4 w-4" /><span className="hidden sm:inline">Sign</span></TabsTrigger>
          <TabsTrigger value="history"><span className="hidden sm:inline">History</span><span className="sm:hidden">Hist</span></TabsTrigger>
        </TabsList>

        <TabsContent value="receive" className="pt-4">
          <ReceivePanel address={account.address} />
        </TabsContent>
        <TabsContent value="send" className="pt-4">
          <SendPanel
            account={account}
            balance={balance?.confirmed ?? 0}
            onSent={refresh}
            ownLabelByAddress={ownLabelByAddress}
          />
        </TabsContent>
        <TabsContent value="sign" className="pt-4">
          <SignPanel account={account} />
        </TabsContent>
        <TabsContent value="history" className="pt-4">
          <HistoryList address={account.address} txs={txs} ownLabelByAddress={ownLabelByAddress} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function TokenSection({ account }: { account: AccountKey }) {
  const [filter, setFilter] = useState<"curated" | "all">("curated");
  const [counts, setCounts] = useState<{ visible: number; total: number }>({ visible: 0, total: 0 });

  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between gap-2 space-y-0 pb-3">
        <CardTitle className="text-sm">
          Tokens{" "}
          <span className="text-xs font-normal text-muted-foreground">
            {counts.total > 0 ? `(${counts.visible} of ${counts.total})` : ""}
          </span>
        </CardTitle>
        <div className="flex shrink-0 items-center gap-1 rounded-md border border-border p-0.5 text-[11px]">
          <button
            type="button"
            onClick={() => setFilter("curated")}
            className={`rounded px-2 py-0.5 transition ${filter === "curated" ? "bg-primary/10 text-primary" : "text-muted-foreground hover:text-foreground"}`}
          >
            Curated
          </button>
          <button
            type="button"
            onClick={() => setFilter("all")}
            className={`rounded px-2 py-0.5 transition ${filter === "all" ? "bg-primary/10 text-primary" : "text-muted-foreground hover:text-foreground"}`}
          >
            All
          </button>
        </div>
      </CardHeader>
      <CardContent className="pt-0">
        <TokenList
          account={account}
          filter={filter}
          onCountChange={(visible, total) => {
            setCounts((prev) =>
              prev.visible === visible && prev.total === total ? prev : { visible, total },
            );
          }}
        />
      </CardContent>
    </Card>
  );
}

function ReceivePanel({ address }: { address: string }) {
  const [qr, setQr] = useState("");
  const [token, setToken] = useState<TokenSelection>({ kind: "txc" });
  useEffect(() => {
    QRCode.toDataURL(address, { width: 256, margin: 1 }).then(setQr);
  }, [address]);

  const tokenName = token.kind === "token"
    ? omniTokenLabel(token.property, token.propertyId)
    : "TXC";

  return (
    <Card>
      <CardContent className="flex flex-col items-center gap-4 pt-6">
        <div className="flex w-full items-center justify-between gap-2 text-xs">
          <span className="text-muted-foreground">Receiving as</span>
          <TokenPicker address={address} value={token} onChange={setToken} variant="label" />
        </div>
        {qr ? (
          <img src={qr} alt="address QR" className="rounded-md border border-border" width={256} height={256} />
        ) : (
          <div className="h-[256px] w-[256px] animate-pulse rounded-md bg-muted" />
        )}
        <div className="w-full break-all rounded-md bg-muted/40 p-3 text-center font-mono text-xs sm:text-sm">
          {address}
        </div>
        {token.kind === "token" && (
          <p className="-mt-2 text-center text-[11px] text-muted-foreground">
            Same TXC address — senders pick <span className="font-medium text-foreground">{tokenName}</span> (#{token.propertyId}) on their end.
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={async () => {
              await copySensitive(address, 60_000);
              toast.success("Address copied");
            }}
          >
            <Copy className="mr-1 h-4 w-4" /> Copy
          </Button>
          <Button variant="outline" size="sm" asChild>
            <a href={TXC_EXPLORER_ADDR(address)} target="_blank" rel="noreferrer">
              <ExternalLink className="mr-1 h-4 w-4" /> Mempool
            </a>
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

/* ───────────────────────── Send (wizard + command) ───────────────────────── */

interface Recipient { address: string; amount: string }


function invalidTxcAddressMessage(address: string): string {
  const original = address.trim();
  const normalized = normalizeTxcAddress(original);
  if (/^txc1/i.test(original)) {
    return /^txc1q/i.test(normalized)
      ? `Invalid address: ${original} (check the full txc1q… address and checksum)`
      : `Invalid address: ${original} (SegWit TXC addresses start with txc1q…)`;
  }
  return `Invalid address: ${original}`;
}

// BIP21-style payment URI parser. Accepts:
//   texitcoin:<addr>?amount=1.23&label=...&message=...
//   <addr>  (bare address)
// Rejects URIs whose scheme belongs to another chain so users don't
// accidentally send TXC to e.g. a Bitcoin invoice.
interface ParsedPaymentUri {
  address: string;
  amount?: string;
  label?: string;
  message?: string;
  wrongChain?: string;
}
const TXC_SCHEMES = new Set(["texitcoin", "txc"]);
const KNOWN_OTHER_CHAIN_SCHEMES = new Set([
  "bitcoin", "btc", "lightning", "litecoin", "ltc", "ethereum", "eth",
  "bitcoincash", "bch", "dogecoin", "doge", "monero", "xmr", "ripple", "xrp",
  "solana", "sol", "tron", "trx", "cardano", "ada", "dash", "zcash", "zec",
]);
function parsePaymentUri(raw: string): ParsedPaymentUri {
  const text = raw.trim();
  if (!text) return { address: "" };
  const schemeMatch = text.match(/^([a-zA-Z][a-zA-Z0-9+\-.]*):(.*)$/s);
  if (!schemeMatch) return { address: text };
  const scheme = schemeMatch[1].toLowerCase();
  const rest = schemeMatch[2];
  if (KNOWN_OTHER_CHAIN_SCHEMES.has(scheme)) {
    return { address: "", wrongChain: scheme };
  }
  if (!TXC_SCHEMES.has(scheme)) {
    // Unknown scheme — treat the whole string as a bare address candidate.
    return { address: text };
  }
  const [addrPart, queryPart = ""] = rest.split("?");
  const params = new URLSearchParams(queryPart);
  return {
    address: addrPart.trim(),
    amount: params.get("amount") ?? undefined,
    label: params.get("label") ?? undefined,
    message: params.get("message") ?? undefined,
  };
}

function SendPanel({
  account,
  balance,
  onSent,
  ownLabelByAddress,
}: {
  account: AccountKey;
  balance: number;
  onSent: () => void;
  ownLabelByAddress: Map<string, string>;
}) {
  const contacts = useContacts();
  const [mode, setMode] = useState<"wizard" | "command">("wizard");
  const [recipients, setRecipients] = useState<Recipient[]>([{ address: "", amount: "" }]);
  const [command, setCommand] = useState("");
  const [feeRate, setFeeRate] = useState(TXC_DEFAULT_FEE_RATE);
  const [busy, setBusy] = useState(false);
  const [scanningIdx, setScanningIdx] = useState<number | null>(null);
  const [confirmedUtxos, setConfirmedUtxos] = useState<Utxo[]>([]);
  const [token, setToken] = useState<TokenSelection>({ kind: "txc" });
  const isToken = token.kind === "token";

  useEffect(() => {
    esplora.feeRates().then((r) => {
      const f = Math.max(r.halfHourFee ?? TXC_DEFAULT_FEE_RATE, 2);
      setFeeRate(f);
    });
  }, []);

  const [immatureNote, setImmatureNote] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [utxos, tip] = await Promise.all([
          esplora.addressUtxosResolved(account.address),
          esplora.tipHeight(),
        ]);
        const confirmed = utxos.filter((u) => u.status.confirmed);
        const { mature, immature } = await partitionMatureUtxos(confirmed, tip);
        if (cancelled) return;
        setConfirmedUtxos(mature);
        if (immature.length > 0) {
          const lockedSats = immature.reduce((s, x) => s + x.utxo.value, 0);
          const minBlocks = Math.min(...immature.map((x) => x.blocksLeft));
          setImmatureNote(
            `${immature.length} coinbase UTXO${immature.length > 1 ? "s" : ""} maturing (${satsToTxc(lockedSats)} TXC locked, ~${minBlocks} block${minBlocks > 1 ? "s" : ""} until next matures).`,
          );
        } else {
          setImmatureNote(null);
        }
      } catch {
        /* ignore */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [account.address]);

  const totalForRecipients = (outs: { amountSats: number }[]) =>
    outs.reduce((s, o) => s + o.amountSats, 0);

  const buildOutputs = async (): Promise<{ address: string; amountSats: number }[]> => {
    if (mode === "command") {
      return parseSendCommand(command).map((o) => ({ ...o, address: normalizeTxcAddress(o.address) }));
    }
    const out: { address: string; amountSats: number }[] = [];
    for (const r of recipients) {
      if (!r.address.trim() || !r.amount.trim()) throw new Error("Fill all recipient rows");
      out.push({ address: normalizeTxcAddress(r.address), amountSats: txcToSats(r.amount) });
    }
    return out;
  };

  const send = async () => {
    setBusy(true);
    try {
      if (token.kind === "token") {
        const r = recipients[0];
        if (!r?.address.trim() || !r?.amount.trim()) {
          throw new Error("Recipient address and amount are required");
        }
        const toAddr = normalizeTxcAddress(r.address);
        const ok = await validateTxcAddress(toAddr);
        if (!ok) throw new Error(invalidTxcAddressMessage(r.address));
        const label = omniTokenLabel(token.property, token.propertyId);
        if (!confirm(
          `Send ${r.amount} ${label} (#${token.propertyId})\nto ${toAddr}\n\nFee rate: ${feeRate} sat/vB\n\nProceed?`,
        )) {
          return;
        }
        const result = await sendToken({
          account,
          propertyId: token.propertyId,
          divisible: token.divisible,
          amount: r.amount,
          to: toAddr,
          feeRate,
        });
        toast.success(`${label} sent`, {
          description: result.txid,
          action: {
            label: "View",
            onClick: () => window.open(TXC_EXPLORER_TX(result.txid), "_blank"),
          },
        });
        setRecipients([{ address: "", amount: "" }]);
        onSent();
        return;
      }
      const outputs = await buildOutputs();
      if (outputs.length === 0) throw new Error("No recipients");

      // Validate addresses + dust
      for (const o of outputs) {
        const ok = await validateTxcAddress(o.address);
        if (!ok) throw new Error(invalidTxcAddressMessage(o.address));
        if (o.amountSats < TXC_DUST_SATS) {
          throw new Error(`Amount below dust (${satsToTxc(TXC_DUST_SATS)} TXC): ${o.address}`);
        }
      }

      const sendTotal = totalForRecipients(outputs);
      if (sendTotal > balance) throw new Error("Total exceeds confirmed balance");

      const utxos = await esplora.addressUtxosResolved(account.address);
      const confirmedAll = utxos.filter((u) => u.status.confirmed);
      const tip = await esplora.tipHeight();
      const { mature: confirmed, immature } = await partitionMatureUtxos(confirmedAll, tip);
      if (confirmed.length === 0) {
        if (immature.length > 0) {
          const minBlocks = Math.min(...immature.map((x) => x.blocksLeft));
          throw new Error(`All confirmed UTXOs are immature coinbase outputs. Next one matures in ~${minBlocks} block(s).`);
        }
        throw new Error("No confirmed UTXOs available");
      }

      // largest-first coin selection
      confirmed.sort((a, b) => b.value - a.value);
      const selected: typeof confirmed = [];
      let total = 0;
      let satisfied = false;
      for (const u of confirmed) {
        selected.push(u);
        total += u.value;
        const estFee = (10 + 148 * selected.length + 34 * (outputs.length + 1)) * feeRate;
        if (total >= sendTotal + estFee) { satisfied = true; break; }
      }
      if (!satisfied) {
        const estFee = (10 + 148 * selected.length + 34 * (outputs.length + 1)) * feeRate;
        const shortBy = sendTotal + estFee - total;
        const immatureSats = immature.reduce((s, x) => s + x.utxo.value, 0);
        const matureSats = confirmed.reduce((s, u) => s + u.value, 0);
        const allConfSats = confirmedAll.reduce((s, u) => s + u.value, 0);
        console.warn("[send] coin-selection short", {
          address: account.address,
          sendTotal,
          estFee,
          shortBy,
          confirmedUtxoCount: confirmedAll.length,
          confirmedUtxoSumTxc: satsToTxc(allConfSats),
          matureUtxoCount: confirmed.length,
          matureSumTxc: satsToTxc(matureSats),
          immatureUtxoCount: immature.length,
          immatureSumTxc: satsToTxc(immatureSats),
        });
        const parts: string[] = [
          `Insufficient funds after fees — short by ~${satsToTxc(shortBy)} TXC.`,
          `Spendable now: ${satsToTxc(matureSats)} TXC across ${confirmed.length} UTXO(s).`,
        ];
        if (immatureSats > 0) {
          parts.push(
            `${satsToTxc(immatureSats)} TXC locked in ${immature.length} immature coinbase output(s); next matures in ~${Math.min(...immature.map((x) => x.blocksLeft))} block(s).`,
          );
        }
        if (allConfSats !== matureSats + immatureSats) {
          parts.push(`(confirmed total on chain: ${satsToTxc(allConfSats)} TXC)`);
        }
        throw new Error(parts.join(" "));
      }

      const { hex, feeSats } = await buildAndSign({
        account,
        utxos: selected,
        outputs,
        feeRate,
      });

      const summary = outputs
        .map((o) => `  ${satsToTxc(o.amountSats)} TXC → ${o.address}`)
        .join("\n");
      if (
        !confirm(
          `Send ${outputs.length} output${outputs.length > 1 ? "s" : ""}:\n${summary}\n\nTotal: ${satsToTxc(sendTotal)} TXC\nNetwork fee: ${satsToTxc(feeSats)} TXC (${feeRate} sat/vB)\n\nProceed?`,
        )
      ) {
        return;
      }
      const txid = await esplora.broadcast(hex);
      toast.success("Broadcasted", {
        description: txid,
        action: {
          label: "View",
          onClick: () => window.open(TXC_EXPLORER_TX(txid), "_blank"),
        },
      });

      // Offer to save unknown destinations to the address book.
      const unknown = Array.from(new Set(outputs.map((o) => o.address))).filter(
        (addr) => !getContact(addr) && !ownLabelByAddress.has(addr),
      );
      for (const addr of unknown) {
        const label = window.prompt(
          `Save this address to your address book?\n\n${addr}\n\nEnter a label, or Cancel to skip.`,
        );
        if (label && label.trim()) {
          try {
            upsertContact({ address: addr, label: label.trim() });
            toast.success(`Saved "${label.trim()}" to contacts`);
          } catch (err) {
            toast.error(err instanceof Error ? err.message : "Could not save contact");
          }
        }
      }

      setRecipients([{ address: "", amount: "" }]);
      setCommand("");
      onSent();
    } catch (e) {
      devError(e);
      toast.error(e instanceof Error ? e.message : "Send failed");
    } finally {
      setBusy(false);
    }
  };

  const updateRecipient = (i: number, patch: Partial<Recipient>) => {
    setRecipients((rs) => rs.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  };

  return (
    <Card>
      <CardContent className="space-y-4 pt-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Label className="text-xs text-muted-foreground">Asset</Label>
            <TokenPicker
              address={account.address}
              value={token}
              onChange={(sel) => {
                setToken(sel);
                if (sel.kind === "token") {
                  // Token sends are single-recipient and don't use command mode.
                  setMode("wizard");
                  setRecipients((rs) => [rs[0] ?? { address: "", amount: "" }]);
                }
              }}
            />
          </div>
          {!isToken && (
            <div className="inline-flex rounded-md border border-border p-1 text-xs">
              <button
                className={`rounded px-3 py-1 ${mode === "wizard" ? "bg-primary text-primary-foreground" : "text-muted-foreground"}`}
                onClick={() => setMode("wizard")}
              >Wizard</button>
              <button
                className={`rounded px-3 py-1 ${mode === "command" ? "bg-primary text-primary-foreground" : "text-muted-foreground"}`}
                onClick={() => setMode("command")}
              ><Terminal className="-mt-0.5 mr-1 inline h-3 w-3" />Command</button>
            </div>
          )}
          <p className="text-xs text-muted-foreground">
            {isToken
              ? <>Fee paid in <span className="font-medium text-foreground">TXC</span></>
              : <>Available: <span className="font-medium text-foreground">{satsToTxc(balance)} TXC</span></>}
          </p>
        </div>


        {immatureNote && (
          <div className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
            {immatureNote} Coinbase outputs need 100 confirmations before they can be spent — these are excluded from sends automatically.
          </div>
        )}

        {mode === "wizard" && (
          <div className="space-y-3">
            {recipients.map((r, i) => (
              <div key={i} className="rounded-md border border-border bg-muted/20 p-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <Label className="text-xs">Recipient {i + 1}</Label>
                  <div className="flex items-center gap-1">
                    {(() => {
                      const match = r.address.trim()
                        ? getContact(r.address.trim())?.label ?? ownLabelByAddress.get(r.address.trim())
                        : null;
                      return match ? (
                        <Badge variant="secondary" className="text-[10px]">{match}</Badge>
                      ) : null;
                    })()}
                    {recipients.length > 1 && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-destructive hover:text-destructive"
                        onClick={() => setRecipients((rs) => rs.filter((_, idx) => idx !== i))}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    )}
                  </div>
                </div>
                <div className="flex gap-2">
                  <Input
                    value={r.address}
                    onChange={(e) => updateRecipient(i, { address: e.target.value })}
                    placeholder="T… or txc1q…"
                    className="font-mono text-xs sm:text-sm"
                  />
                  <ContactsPicker
                    contacts={contacts}
                    onPick={(addr) => updateRecipient(i, { address: addr })}
                  />
                  <Button variant="outline" size="icon" onClick={() => setScanningIdx(scanningIdx === i ? null : i)}>
                    <ScanLine className="h-4 w-4" />
                  </Button>
                </div>
                {scanningIdx === i && (
                  <div className="overflow-hidden rounded-md border border-border">
                    <Scanner
                      onScan={(results) => {
                        const text = results[0]?.rawValue;
                        if (!text) return;
                        const parsed = parsePaymentUri(text);
                        if (parsed.wrongChain) {
                          toast.error(`This QR is for ${parsed.wrongChain.toUpperCase()}, not TEXITcoin. Scan cancelled.`);
                          setScanningIdx(null);
                          return;
                        }
                        if (!parsed.address) {
                          toast.error("No address found in QR code");
                          setScanningIdx(null);
                          return;
                        }
                        const patch: Partial<Recipient> = { address: parsed.address };
                        if (parsed.amount && !isToken) patch.amount = parsed.amount;
                        updateRecipient(i, patch);
                        if (parsed.amount && isToken) {
                          toast.message("Amount in QR ignored for token sends — enter token amount manually.");
                        }
                        if (parsed.label || parsed.message) {
                          toast.message(parsed.label ? `Payee: ${parsed.label}` : `Memo: ${parsed.message}`);
                        }
                        setScanningIdx(null);
                      }}
                      onError={() => setScanningIdx(null)}
                      constraints={{ facingMode: "environment" }}
                    />
                  </div>
                )}
                <div className="flex gap-2">
                  <Input
                    value={r.amount}
                    onChange={(e) => updateRecipient(i, { amount: e.target.value })}
                    placeholder={isToken ? `0.0 ${omniTokenLabel(token.kind === "token" ? token.property : null, token.kind === "token" ? token.propertyId : 0)}` : "0.0 TXC"}
                    inputMode="decimal"
                  />
                  {!isToken && i === recipients.length - 1 && (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => {
                        const numInputs = confirmedUtxos.length;
                        const spendable = confirmedUtxos.reduce((s, u) => s + u.value, 0);
                        const otherSats = recipients.reduce((s, x, idx) => {
                          if (idx === i) return s;
                          try { return s + txcToSats(x.amount || "0"); } catch { return s; }
                        }, 0);
                        const inputVB = estimateInputVBytes(account.type) * numInputs;
                        const estFee = Math.ceil((11 + inputVB + 34 * (recipients.length + 1)) * feeRate) + 50;
                        const max = Math.max(0, spendable - estFee - otherSats);
                        updateRecipient(i, { amount: satsToTxc(max) });
                      }}
                      disabled={confirmedUtxos.length === 0}
                    >
                      Max
                    </Button>
                  )}
                </div>
              </div>
            ))}
            {!isToken && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setRecipients((rs) => [...rs, { address: "", amount: "" }])}
                className="w-full"
              >
                <Plus className="mr-1 h-4 w-4" /> Add recipient
              </Button>
            )}
          </div>
        )}


        {mode === "command" && (
          <div className="space-y-2">
            <Label htmlFor="cmd" className="text-xs">Command</Label>
            <Textarea
              id="cmd"
              rows={6}
              value={command}
              onChange={(e) => setCommand(e.target.value)}
              className="font-mono text-xs sm:text-sm"
              placeholder={`Examples:\n\nsend T... 1.25\nsend txc1q... 1.25\n\nsendmany T...A 0.5 txc1q... 0.25 T...C 0.1\n\n{ "T...A": 0.5, "txc1q...": 0.25 }\n\n# or one per line (address,amount):\nT...A,0.5\ntxc1q...,0.25`}
            />
            <p className="text-xs text-muted-foreground">
              One per line as <code>address,amount</code> (or space-separated), pairs on one line, or JSON.
              Verbs <code>send</code> / <code>sendmany</code> are optional. Amounts are in TXC.
            </p>
          </div>
        )}

        <div>
          <Label htmlFor="fee">Fee rate (sat/vB)</Label>
          <Input
            id="fee"
            type="number"
            min={1}
            value={feeRate}
            onChange={(e) => setFeeRate(Math.max(1, Number(e.target.value) || 1))}
          />
        </div>
        <Button className="w-full" onClick={send} disabled={busy}>
          {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          <Send className="mr-2 h-4 w-4" /> Send
        </Button>
      </CardContent>
    </Card>
  );
}

/* ───────────────────────── Sign / Verify ───────────────────────── */

function SignPanel({ account }: { account: AccountKey }) {
  const [tab, setTab] = useState<"sign" | "verify">("sign");

  // Sign state
  const [signMsg, setSignMsg] = useState("");
  const [signature, setSignature] = useState("");
  const [signBusy, setSignBusy] = useState(false);

  // Verify state
  const [vAddr, setVAddr] = useState(account.address);
  const [vMsg, setVMsg] = useState("");
  const [vSig, setVSig] = useState("");
  const [vResult, setVResult] = useState<null | "ok" | "bad">(null);
  const [vBusy, setVBusy] = useState(false);

  const doSign = async () => {
    setSignBusy(true);
    try {
      if (!signMsg) throw new Error("Enter a message");
      const sig = await signMessage(account, signMsg);
      setSignature(sig);
      toast.success("Message signed");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Sign failed");
    } finally {
      setSignBusy(false);
    }
  };

  const doVerify = async () => {
    setVBusy(true);
    setVResult(null);
    try {
      const ok = await verifyMessage(vAddr, vMsg, vSig);
      setVResult(ok ? "ok" : "bad");
    } catch {
      setVResult("bad");
    } finally {
      setVBusy(false);
    }
  };

  return (
    <Card>
      <CardContent className="space-y-4 pt-6">
        <div className="inline-flex rounded-md border border-border p-1 text-xs">
          <button
            className={`rounded px-3 py-1 ${tab === "sign" ? "bg-primary text-primary-foreground" : "text-muted-foreground"}`}
            onClick={() => setTab("sign")}
          >Sign</button>
          <button
            className={`rounded px-3 py-1 ${tab === "verify" ? "bg-primary text-primary-foreground" : "text-muted-foreground"}`}
            onClick={() => setTab("verify")}
          >Verify</button>
        </div>

        {tab === "sign" ? (
          <>
            <div>
              <Label className="text-xs">Signing address</Label>
              <div className="break-all rounded-md bg-muted/40 p-2 font-mono text-xs">{account.address}</div>
            </div>
            <div>
              <Label htmlFor="msg">Message</Label>
              <Textarea id="msg" rows={4} value={signMsg} onChange={(e) => setSignMsg(e.target.value)} />
            </div>
            <Button className="w-full" onClick={doSign} disabled={signBusy || !signMsg}>
              {signBusy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              <FileSignature className="mr-2 h-4 w-4" /> Sign message
            </Button>
            {signature && (
              <div>
                <Label className="text-xs">Signature (base64, BTC-compatible)</Label>
                <div className="break-all rounded-md bg-muted/40 p-2 font-mono text-xs">{signature}</div>
                <Button
                  variant="outline"
                  size="sm"
                  className="mt-2"
                  onClick={async () => {
                    await navigator.clipboard.writeText(signature);
                    toast.success("Signature copied");
                  }}
                >
                  <Copy className="mr-1 h-4 w-4" /> Copy signature
                </Button>
              </div>
            )}
          </>
        ) : (
          <>
            <div>
              <Label htmlFor="vaddr">Address</Label>
              <Input id="vaddr" value={vAddr} onChange={(e) => setVAddr(e.target.value)} className="font-mono text-xs sm:text-sm" />
            </div>
            <div>
              <Label htmlFor="vmsg">Message</Label>
              <Textarea id="vmsg" rows={3} value={vMsg} onChange={(e) => setVMsg(e.target.value)} />
            </div>
            <div>
              <Label htmlFor="vsig">Signature</Label>
              <Textarea id="vsig" rows={2} value={vSig} onChange={(e) => setVSig(e.target.value)} className="font-mono text-xs" />
            </div>
            <Button className="w-full" onClick={doVerify} disabled={vBusy || !vAddr || !vMsg || !vSig}>
              {vBusy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Verify
            </Button>
            {vResult === "ok" && (
              <div className="rounded-md border border-primary/50 bg-primary/10 px-3 py-2 text-sm text-primary">
                ✓ Valid signature for this address
              </div>
            )}
            {vResult === "bad" && (
              <div className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-sm text-destructive">
                ✗ Signature does NOT match this address
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}


function HistoryList({
  address,
  txs,
  ownLabelByAddress,
}: {
  address: string;
  txs: Tx[] | null;
  ownLabelByAddress: Map<string, string>;
}) {
  const contacts = useContacts();
  const contactByAddress = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of contacts) m.set(c.address, c.label);
    return m;
  }, [contacts]);
  const [metaNonce, setMetaNonce] = useState(0);

  // Kick off property metadata lookups for any Omni tx whose property we
  // haven't cached yet; bump nonce on resolution so rows re-render with
  // the proper token name.
  useEffect(() => {
    if (!txs) return;
    const seen = new Set<number>();
    for (const tx of txs) {
      for (const v of tx.vout) {
        if (typeof v.scriptpubkey !== "string") continue;
        const payload = parseOmniScriptHex(v.scriptpubkey);
        if (!payload) continue;
        const pid = "propertyid" in payload ? payload.propertyid : null;
        if (pid == null || seen.has(pid)) continue;
        seen.add(pid);
        if (getCachedProperty(pid) === undefined) {
          lookupProperty(pid).then(() => setMetaNonce((n) => n + 1));
        }
      }
    }
  }, [txs]);


  if (!txs) {
    return (
      <div className="flex items-center justify-center py-10 text-muted-foreground">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading history…
      </div>
    );
  }
  if (txs.length === 0) {
    return (
      <div className="rounded-md border border-dashed border-border py-10 text-center text-sm text-muted-foreground">
        No transactions yet.
      </div>
    );
  }
  return (
    <div className="space-y-2">
      {txs.map((tx) => {
        const inFromMe = tx.vin.reduce(
          (s, v) => s + (v.prevout?.scriptpubkey_address === address ? v.prevout.value : 0),
          0,
        );
        const outToMe = tx.vout.reduce(
          (s, v) => s + (v.scriptpubkey_address === address ? v.value : 0),
          0,
        );
        const delta = outToMe - inFromMe;
        const incoming = delta >= 0;

        // Counterparty = first input from someone else (incoming) or first output to someone else (outgoing).
        const counterparty = incoming
          ? tx.vin.map((v) => v.prevout?.scriptpubkey_address).find((a) => a && a !== address)
          : tx.vout.map((v) => v.scriptpubkey_address).find((a) => a && a !== address);
        const cpLabel = counterparty
          ? contactByAddress.get(counterparty) ?? ownLabelByAddress.get(counterparty)
          : undefined;
        const cpIsOwn = counterparty ? ownLabelByAddress.has(counterparty) : false;

        let omniBadge: { text: string; title?: string } | null = null;
        for (const v of tx.vout) {
          if (typeof v.scriptpubkey !== "string") continue;
          const payload = parseOmniScriptHex(v.scriptpubkey);
          if (!payload) continue;
          if (payload.kind === "simple_send" || payload.kind === "send_to_many" || payload.kind === "grant" || payload.kind === "revoke") {
            const prop = getCachedProperty(payload.propertyid) ?? null;
            const name = omniTokenLabel(prop, payload.propertyid);
            const amt = formatOmniAmount(payload.amount, prop?.divisible ?? true);
            const verb = payload.kind === "grant" ? "Minted" : payload.kind === "revoke" ? "Burned" : "Token";
            omniBadge = {
              text: payload.kind === "simple_send" || payload.kind === "send_to_many" ? `${amt} ${name}` : `${verb} ${amt} ${name}`,
              title: `Property #${payload.propertyid}`,
            };
          } else if (payload.kind === "create_fixed" || payload.kind === "create_managed") {
            omniBadge = { text: `Created ${payload.name || "token"}` };
          }
          break;
        }
        // Reference nonce so the row re-renders when metadata resolves.
        void metaNonce;

        return (
          <a
            key={tx.txid}
            href={TXC_EXPLORER_TX(tx.txid)}
            target="_blank"
            rel="noreferrer"
            className="flex items-center justify-between rounded-md border border-border bg-card px-4 py-3 transition hover:border-foreground/30"
          >
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-sm">
                <Badge variant={incoming ? "default" : "secondary"}>
                  {incoming ? "Received" : "Sent"}
                </Badge>
                {!tx.status.confirmed && <Badge variant="outline">Pending</Badge>}
                {omniBadge && (
                  <Badge
                    variant="outline"
                    className="border-emerald-500/40 text-emerald-600 dark:text-emerald-400"
                    title={omniBadge.title}
                  >
                    {omniBadge.text}
                  </Badge>
                )}
                {cpLabel && (
                  <span className="truncate text-xs text-muted-foreground">
                    {incoming ? "from" : "to"}{" "}
                    <span className="font-medium text-foreground">{cpLabel}</span>
                    {cpIsOwn && <span className="ml-1 text-[10px] uppercase tracking-wide">own</span>}
                  </span>
                )}
              </div>
              <div className="mt-1 truncate font-mono text-xs text-muted-foreground">
                {tx.txid}
              </div>
            </div>
            <div className={`text-right text-sm font-medium ${incoming ? "text-foreground" : ""}`}>
              {incoming ? "+" : ""}
              {formatTxc(delta)}
            </div>
          </a>
        );
      })}
    </div>
  );
}

/* ───────────────────────── Contacts picker (Send) ───────────────────────── */

function ContactsPicker({
  contacts,
  onPick,
}: {
  contacts: Contact[];
  onPick: (address: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return contacts;
    return contacts.filter(
      (c) => c.label.toLowerCase().includes(q) || c.address.toLowerCase().includes(q),
    );
  }, [contacts, query]);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="outline" size="icon" title="Pick from address book">
          <BookUser className="h-4 w-4" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-72 p-2" align="end">
        {contacts.length === 0 ? (
          <p className="px-2 py-3 text-center text-xs text-muted-foreground">
            No saved contacts yet. Add some from the sidebar.
          </p>
        ) : (
          <>
            <Input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search…"
              className="mb-2 h-8"
            />
            <div className="max-h-56 space-y-0.5 overflow-y-auto">
              {filtered.length === 0 ? (
                <p className="px-2 py-3 text-center text-xs text-muted-foreground">No matches.</p>
              ) : (
                filtered.map((c) => (
                  <button
                    key={c.address}
                    type="button"
                    onClick={() => {
                      onPick(c.address);
                      setOpen(false);
                      setQuery("");
                    }}
                    className="w-full rounded px-2 py-1.5 text-left transition hover:bg-muted"
                  >
                    <div className="truncate text-sm font-medium">{c.label}</div>
                    <div className="truncate font-mono text-[10px] text-muted-foreground">{c.address}</div>
                  </button>
                ))
              )}
            </div>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}


/* ───────────────────────── Sweep legacy backup ───────────────────────── */

interface ScannedKey {
  wif: string;
  type: string;
  account: AccountKey;
  utxos: Utxo[];
  balance: number;
  error?: string;
}

function SweepDialog({
  open,
  onOpenChange,
  destination,
  destinationLabel,
  onImportWifBulk,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  destination: string;
  destinationLabel: string;
  onImportWifBulk: (passphrase: string, items: { wif: string; label?: string }[]) => Promise<number>;
}) {
  const [importPass, setImportPass] = useState("");
  const [importBusy, setImportBusy] = useState(false);
  const [importedCount, setImportedCount] = useState<number | null>(null);
  const [step, setStep] = useState<"upload" | "scanning" | "review" | "broadcasting" | "done">("upload");
  const [backupText, setBackupText] = useState("");
  const [password, setPassword] = useState("");
  const [scanned, setScanned] = useState<ScannedKey[]>([]);
  const [feeRate, setFeeRate] = useState(TXC_DEFAULT_FEE_RATE);
  const [progress, setProgress] = useState("");
  const [txid, setTxid] = useState("");

  const reset = () => {
    setStep("upload");
    setBackupText("");
    setPassword("");
    setScanned([]);
    setProgress("");
    setTxid("");
    setImportPass("");
    setImportedCount(null);
  };

  const handleImportAll = async () => {
    const usable = scanned.filter((k) => !k.error && k.account);
    if (usable.length === 0) {
      toast.error("No keys to import");
      return;
    }
    setImportBusy(true);
    try {
      const n = await onImportWifBulk(
        importPass,
        usable.map((k) => ({ wif: k.wif, label: `Legacy ${k.account.address.slice(0, 6)}…` })),
      );
      setImportedCount(n);
      if (n === 0) toast.message("All keys were already in your wallet");
      else toast.success(`Imported ${n} key${n === 1 ? "" : "s"} into wallet`);
      setImportPass("");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Import failed");
    } finally {
      setImportBusy(false);
    }
  };

  useEffect(() => {
    if (!open) reset();
  }, [open]);

  useEffect(() => {
    if (open) {
      esplora.feeRates().then((r) => {
        setFeeRate(Math.max(r.halfHourFee ?? TXC_DEFAULT_FEE_RATE, 2));
      }).catch(() => {});
    }
  }, [open]);

  const onFile = async (file: File) => {
    const text = await file.text();
    setBackupText(text);
  };

  const decryptAndScan = async () => {
    setStep("scanning");
    setProgress("Decrypting backup…");
    try {
      const entries = await decryptLegacyBackup(backupText, password);
      setProgress(`Found ${entries.length} keys. Checking balances…`);

      const tip = await esplora.tipHeight().catch(() => 0);
      const results: ScannedKey[] = [];
      for (let i = 0; i < entries.length; i++) {
        const e = entries[i];
        setProgress(`Checking key ${i + 1} of ${entries.length}…`);
        try {
          const acct = await importWif(e.wif);
          // Throttle slightly to avoid hammering the API.
          const utxos = await esplora.addressUtxosResolved(acct.address);
          const confAll = utxos.filter((u) => u.status.confirmed);
          // Exclude immature coinbase outputs — they can't be swept.
          const { mature: conf } = tip
            ? await partitionMatureUtxos(confAll, tip)
            : { mature: confAll };
          const balance = conf.reduce((s, u) => s + u.value, 0);
          results.push({ wif: e.wif, type: e.type, account: acct, utxos: conf, balance });
        } catch (err) {
          results.push({
            wif: e.wif,
            type: e.type,
            account: null as unknown as AccountKey,
            utxos: [],
            balance: 0,
            error: err instanceof Error ? err.message : "Unknown error",
          });
        }
      }
      setScanned(results);
      setStep("review");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Failed to decrypt backup");
      setStep("upload");
    }
  };

  const fundedKeys = scanned.filter((s) => s.balance > 0 && !s.error);
  const totalSats = fundedKeys.reduce((s, k) => s + k.balance, 0);
  const totalUtxos = fundedKeys.reduce((s, k) => s + k.utxos.length, 0);
  const estVBytes = 10 + 148 * totalUtxos + 34;
  const estFee = Math.max(estVBytes * feeRate, 250);
  const estSend = totalSats - estFee;

  const sweep = async () => {
    setStep("broadcasting");
    try {
      const inputs = fundedKeys.map((k) => ({ account: k.account, utxos: k.utxos }));
      const { hex } = await buildAndSignSweep({ inputs, destination, feeRate });
      const tx = await esplora.broadcast(hex);
      setTxid(tx);
      setStep("done");
      toast.success("Sweep broadcast!");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Sweep failed");
      setStep("review");
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Restore & sweep old wallet backup</DialogTitle>
          <DialogDescription>
            Decrypt a <code>backup_*.txt</code> file from the old TXC wallet site, then move every balance to your current wallet's first account.
          </DialogDescription>
        </DialogHeader>

        {step === "upload" && (
          <div className="space-y-3">
            <div>
              <Label className="text-xs">Backup file (.txt)</Label>
              <Input
                type="file"
                accept=".txt,text/plain"
                onChange={(e) => e.target.files?.[0] && onFile(e.target.files[0])}
                className="mt-1"
              />
              {backupText && (
                <p className="mt-1 text-xs text-muted-foreground">
                  Loaded {backupText.length} chars.
                </p>
              )}
            </div>
            <div>
              <Label className="text-xs">Backup password</Label>
              <Input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="The password used when the backup was created"
                className="mt-1"
              />
            </div>
            <div className="rounded-md border border-border bg-muted/30 p-3 text-xs text-muted-foreground">
              <div className="font-medium text-foreground">Destination</div>
              <div>{destinationLabel}</div>
              <div className="break-all font-mono text-[11px]">{destination}</div>
            </div>
            <DialogFooter>
              <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
              <Button onClick={decryptAndScan} disabled={!backupText || !password}>
                Decrypt & scan
              </Button>
            </DialogFooter>
          </div>
        )}

        {step === "scanning" && (
          <div className="flex flex-col items-center gap-3 py-8">
            <Loader2 className="h-8 w-8 animate-spin text-primary" />
            <p className="text-sm text-muted-foreground">{progress}</p>
          </div>
        )}

        {step === "review" && (
          <div className="space-y-3">
            <div className="rounded-md border border-border bg-muted/30 p-3 text-sm">
              <div className="flex justify-between"><span>Keys recovered</span><span className="font-mono">{scanned.length}</span></div>
              <div className="flex justify-between"><span>Funded addresses</span><span className="font-mono">{fundedKeys.length}</span></div>
              <div className="flex justify-between"><span>UTXOs</span><span className="font-mono">{totalUtxos}</span></div>
              <div className="flex justify-between"><span>Total balance</span><span className="font-mono">{satsToTxc(totalSats)} TXC</span></div>
              <div className="flex justify-between"><span>Estimated fee ({feeRate} sat/vB)</span><span className="font-mono">{satsToTxc(estFee)} TXC</span></div>
              <div className="mt-1 flex justify-between border-t border-border pt-1 font-medium">
                <span>You will receive</span>
                <span className="font-mono">{satsToTxc(Math.max(0, estSend))} TXC</span>
              </div>
            </div>

            {scanned.length > 0 && (
              <div className="max-h-56 overflow-y-auto rounded-md border border-border text-xs">
                {scanned.map((k, i) => (
                  <div key={i} className="flex items-center justify-between gap-2 border-b border-border px-2 py-1 last:border-0">
                    <span className="flex min-w-0 items-center gap-1 truncate font-mono">
                      <span className="w-3 shrink-0 text-muted-foreground">{k.type}</span>
                      <span className="truncate">{k.account?.address ?? "(derive failed)"}</span>
                    </span>
                    <span className="ml-2 shrink-0 font-mono">
                      {k.error ? <span className="text-destructive" title={k.error}>err</span> : satsToTxc(k.balance)}
                    </span>
                  </div>
                ))}
              </div>
            )}

            <div className="rounded-md border border-border bg-muted/30 p-2 text-xs text-muted-foreground">
              Funds will be sent to <span className="break-all font-mono">{destination}</span>
            </div>

            <div className="space-y-2 rounded-md border border-border bg-muted/30 p-3">
              <div className="text-xs font-medium">
                Also import these {scanned.filter((k) => !k.error).length} key{scanned.filter((k) => !k.error).length === 1 ? "" : "s"} into your wallet
              </div>
              <p className="text-[11px] text-muted-foreground">
                Keeps the private keys so you can still sign messages from those addresses after the old site is gone.
              </p>
              {importedCount !== null ? (
                <div className="text-xs text-primary">Imported {importedCount} key{importedCount === 1 ? "" : "s"}.</div>
              ) : (
                <div className="flex gap-2">
                  <Input
                    type="password"
                    placeholder="Vault password"
                    value={importPass}
                    onChange={(e) => setImportPass(e.target.value)}
                    className="h-8 text-xs"
                  />
                  <Button size="sm" variant="outline" disabled={importBusy || !importPass} onClick={handleImportAll}>
                    {importBusy && <Loader2 className="mr-1 h-3 w-3 animate-spin" />} Import keys
                  </Button>
                </div>
              )}
            </div>

            <DialogFooter>
              <Button variant="ghost" onClick={() => onOpenChange(false)}>Close</Button>
              <Button onClick={sweep} disabled={fundedKeys.length === 0 || estSend <= 546}>
                Sweep {satsToTxc(Math.max(0, estSend))} TXC
              </Button>
            </DialogFooter>
          </div>
        )}

        {step === "broadcasting" && (
          <div className="flex flex-col items-center gap-3 py-8">
            <Loader2 className="h-8 w-8 animate-spin text-primary" />
            <p className="text-sm text-muted-foreground">Signing & broadcasting sweep transaction…</p>
          </div>
        )}

        {step === "done" && (
          <div className="space-y-3">
            <div className="rounded-md border border-border bg-muted/30 p-3 text-sm">
              <div className="font-medium">Sweep broadcast</div>
              <div className="mt-1 break-all font-mono text-xs">{txid}</div>
            </div>

            <div className="space-y-2 rounded-md border border-border bg-muted/30 p-3">
              <div className="text-xs font-medium">
                Import {scanned.filter((k) => !k.error).length} swept key{scanned.filter((k) => !k.error).length === 1 ? "" : "s"} into your wallet
              </div>
              <p className="text-[11px] text-muted-foreground">
                Addresses are now empty, but keeping the keys lets you sign messages from them later.
              </p>
              {importedCount !== null ? (
                <div className="text-xs text-primary">Imported {importedCount} key{importedCount === 1 ? "" : "s"}.</div>
              ) : (
                <div className="flex gap-2">
                  <Input
                    type="password"
                    placeholder="Vault password"
                    value={importPass}
                    onChange={(e) => setImportPass(e.target.value)}
                    className="h-8 text-xs"
                  />
                  <Button size="sm" variant="outline" disabled={importBusy || !importPass} onClick={handleImportAll}>
                    {importBusy && <Loader2 className="mr-1 h-3 w-3 animate-spin" />} Import
                  </Button>
                </div>
              )}
            </div>
            <DialogFooter>
              <Button variant="outline" asChild>
                <a href={TXC_EXPLORER_TX(txid)} target="_blank" rel="noreferrer">
                  <ExternalLink className="mr-1 h-4 w-4" /> View on explorer
                </a>
              </Button>
              <Button onClick={() => onOpenChange(false)}>Done</Button>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
