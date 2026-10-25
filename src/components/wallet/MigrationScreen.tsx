// Full-page takeover when legacy TXC wallet data is detected at this origin
// and no new vault exists yet. Forces the user through a strict 4-step flow:
//   1) decrypt the old keys with the OLD password
//   2) set a NEW vault passphrase (we build a vault containing a fresh
//      mnemonic + the imported WIFs, force-download an encrypted backup,
//      and round-trip verify the saved vault before advancing)
//   3) show the new recovery phrase; require a typed word-back challenge
//   4) sweep REVIEW screen → explicit broadcast (never auto-fires)
//
// Legacy localStorage data is never wiped by this flow except via the
// explicit "Discard old data" button in step 1. The on-chain sweep is the
// only irreversible action — it is gated behind two typed confirmations.

import { useEffect, useMemo, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import {
  KeyRound,
  Loader2,
  ShieldAlert,
  Trash2,
  Download,
  ArrowRightLeft,
  ExternalLink,
  Copy,
  CheckCircle2,
  Circle,
  RefreshCw,
  Eye,
  EyeOff,
} from "lucide-react";
import {
  decryptLegacyFromLocalStorage,
  wipeLegacyWalletData,
  type LegacyImportItem,
} from "@/lib/txc/legacy-import";
import { markMigrationDone } from "@/lib/txc/legacy-detect";
import { encryptJson, decryptJson, type EncryptedBlob } from "@/lib/txc/crypto";
import { loadVault, saveVault, type VaultPayload } from "@/lib/txc/storage";
import {
  importWif,
  generateMnemonic,
  deriveAccount,
  buildAndSignSweep,
  type AccountKey,
} from "@/lib/txc/wallet";
import { esplora, type Utxo } from "@/lib/txc/esplora";
import { TXC_DEFAULT_FEE_RATE, TXC_EXPLORER_TX } from "@/lib/txc/network";
import { formatTxc } from "@/lib/txc/units";
import { copySensitive } from "@/lib/txc/clipboard";

interface Props {
  /** Called when migration completes or is explicitly discarded. */
  onDone?: () => void;
}

type Step = "decrypt" | "newpass" | "showseed" | "confirm" | "sweep";

const STEPS: { id: Step; label: string }[] = [
  { id: "decrypt", label: "Decrypt old wallet" },
  { id: "newpass", label: "Set new password" },
  { id: "showseed", label: "Save recovery phrase" },
  { id: "confirm", label: "Confirm words" },
  { id: "sweep", label: "Sweep to new wallet" },
];

const MIGRATION_RECEIPT_KEY = "txc-migration-receipt";

/* ───────────────────────── utils ───────────────────────── */

function downloadBlob(filename: string, contents: string, mime = "text/plain") {
  const file = new Blob([contents], { type: mime });
  const url = URL.createObjectURL(file);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function downloadEncryptedVault(blob: EncryptedBlob) {
  const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  downloadBlob(
    `txc-wallet-migration-backup-${ts}.json`,
    JSON.stringify(blob, null, 2),
    "application/json",
  );
}

/** Pick `n` distinct indices in [0, len). Used for the word-back challenge. */
function pickIndices(n: number, len: number): number[] {
  if (n >= len) return Array.from({ length: len }, (_, i) => i);
  const set = new Set<number>();
  while (set.size < n) set.add(Math.floor(Math.random() * len));
  return [...set].sort((a, b) => a - b);
}

/* ───────────────────────── component ───────────────────────── */

export function MigrationScreen({ onDone }: Props) {
  const [step, setStep] = useState<Step>("decrypt");
  const [busy, setBusy] = useState(false);

  // Step 1
  const [oldPass, setOldPass] = useState("");
  const [decrypted, setDecrypted] = useState<LegacyImportItem[] | null>(null);

  // Step 2
  const [newPass1, setNewPass1] = useState("");
  const [newPass2, setNewPass2] = useState("");

  // Step 3
  const [newMnemonic, setNewMnemonic] = useState<string | null>(null);
  const [newAddress, setNewAddress] = useState<string | null>(null);
  const [seedVisible, setSeedVisible] = useState(true);
  const [challengeIdx, setChallengeIdx] = useState<number[] | null>(null);
  const [challengeAnswers, setChallengeAnswers] = useState<string[]>([]);

  // Step 4 — review
  const [reviewLoading, setReviewLoading] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [sweepInputs, setSweepInputs] = useState<
    { account: AccountKey; utxos: { txid: string; vout: number; value: number }[] }[]
  >([]);
  const [feeRate, setFeeRate] = useState<number | null>(null);
  const [estFee, setEstFee] = useState<number | null>(null);
  const [estNet, setEstNet] = useState<number | null>(null);
  const [confirmAddrTail, setConfirmAddrTail] = useState("");

  // Step 4 — result
  const [sweepInfo, setSweepInfo] = useState<{
    txid?: string;
    amountSats?: number;
    feeSats?: number;
    nothingToSweep?: boolean;
    error?: string;
  } | null>(null);

  /* ─────────── Step 1: decrypt ─────────── */
  const decrypt = async () => {
    if (!oldPass) return toast.error("Enter the old wallet password");
    setBusy(true);
    try {
      const items = await decryptLegacyFromLocalStorage(oldPass);
      if (items.length === 0) throw new Error("No keys recovered");
      setDecrypted(items);
      setStep("newpass");
      toast.success(`Recovered ${items.length} account${items.length === 1 ? "" : "s"}`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Decryption failed");
    } finally {
      setBusy(false);
    }
  };

  const discard = () => {
    if (
      typeof window !== "undefined" &&
      !window.confirm(
        "Discard the old wallet data on this device? This cannot be undone. " +
          "Make sure you have your old backup file before continuing.",
      )
    )
      return;
    wipeLegacyWalletData();
    markMigrationDone();
    toast.success("Old wallet data removed");
    onDone?.();
    if (typeof window !== "undefined") window.location.reload();
  };

  /* ─────────── Step 2: create vault (round-trip verified) ─────────── */
  const createVault = async () => {
    if (!decrypted) return;
    if (newPass1.length < 12) return toast.error("New password must be at least 12 characters");
    if (newPass1 !== newPass2) return toast.error("Passwords don't match");

    setBusy(true);
    try {
      const importedList: NonNullable<VaultPayload["imported"]> = [];
      for (const d of decrypted) {
        try {
          const acct = await importWif(d.wif, d.label, d.type);
          importedList.push({ wif: d.wif, label: acct.label, type: d.type });
        } catch {
          /* skip bad keys */
        }
      }
      if (importedList.length === 0) throw new Error("No valid keys to import");

      const mnemonic = await generateMnemonic(128);
      const first = await deriveAccount(mnemonic, 0, "segwit", "Main");

      const payload: VaultPayload = {
        mnemonic,
        derivedCount: 0,
        segwitDerivedCount: 1,
        imported: importedList,
        createdAt: Date.now(),
      };
      const blob = await encryptJson(payload, newPass1);
      saveVault(blob);
      downloadEncryptedVault(blob);

      // Round-trip: re-read from localStorage, decrypt, re-derive, compare.
      // If ANY of this fails the on-chain sweep never happens.
      const reread = loadVault();
      if (!reread) throw new Error("Vault wasn't saved to browser storage");
      const roundTripped = await decryptJson<VaultPayload>(reread, newPass1);
      if (!roundTripped.mnemonic) throw new Error("Round-trip check failed: no mnemonic");
      const verifyAccount = await deriveAccount(roundTripped.mnemonic, 0, "segwit", "Main");
      if (verifyAccount.address !== first.address) {
        throw new Error("Round-trip check failed: derived address mismatch");
      }

      setNewMnemonic(mnemonic);
      setNewAddress(first.address);
      // Reset/regenerate the word-back challenge for this seed.
      setChallengeIdx(pickIndices(3, mnemonic.split(" ").length));
      setChallengeAnswers(["", "", ""]);
      setSeedVisible(true);
      setStep("showseed");
      toast.success("Vault saved & backup downloaded — verified");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Migration failed");
    } finally {
      setBusy(false);
    }
  };

  /* ─────────── Step 3: show seed + word-back challenge ─────────── */
  const downloadSeed = () => {
    if (!newMnemonic || !newAddress) return;
    const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const txt =
      `TEXITcoin Wallet — Recovery Phrase\n` +
      `Generated: ${new Date().toISOString()}\n` +
      `First address (SegWit): ${newAddress}\n\n` +
      `Mnemonic (12 words):\n${newMnemonic}\n\n` +
      `Keep this file OFFLINE. Anyone with these words can spend your coins.\n`;
    downloadBlob(`txc-wallet-recovery-${ts}.txt`, txt);
    toast.success("Recovery file downloaded");
  };

  const copySeed = async () => {
    if (!newMnemonic) return;
    await copySensitive(newMnemonic);
    toast.success("Recovery phrase copied");
  };

  const regenChallenge = () => {
    if (!newMnemonic) return;
    setChallengeIdx(pickIndices(3, newMnemonic.split(" ").length));
    setChallengeAnswers(["", "", ""]);
    setSeedVisible(true);
  };

  const challengePassed = useMemo(() => {
    if (!newMnemonic || !challengeIdx) return false;
    const words = newMnemonic.split(" ");
    return challengeIdx.every(
      (idx, i) =>
        (challengeAnswers[i] ?? "").trim().toLowerCase() ===
        (words[idx] ?? "").toLowerCase(),
    );
  }, [newMnemonic, challengeIdx, challengeAnswers]);

  /* ─────────── Step 4: review (auto-fetch) → broadcast (manual) ─────────── */
  const loadReview = async () => {
    if (!decrypted || !newAddress) return;
    setReviewLoading(true);
    setReviewError(null);
    try {
      const accounts: AccountKey[] = [];
      for (const d of decrypted) {
        try {
          accounts.push(await importWif(d.wif, d.label, d.type));
        } catch {
          /* skip bad keys */
        }
      }

      const utxoLists = await Promise.all(
        accounts.map(async (a) => {
          try {
            const u: Utxo[] = await esplora.addressUtxos(a.address);
            return u.filter((x) => x.status?.confirmed);
          } catch {
            return [] as Utxo[];
          }
        }),
      );

      const inputs = accounts
        .map((account, i) => ({
          account,
          utxos: utxoLists[i].map((u) => ({
            txid: u.txid,
            vout: u.vout,
            value: u.value,
          })),
        }))
        .filter((g) => g.utxos.length > 0);

      setSweepInputs(inputs);

      if (inputs.length === 0) {
        setFeeRate(null);
        setEstFee(null);
        setEstNet(null);
        return;
      }

      const fees = await esplora
        .feeRates()
        .catch(() => ({}) as Record<string, number>);
      const rate = Math.max(
        1,
        Math.round(fees.halfHourFee ?? fees.hourFee ?? TXC_DEFAULT_FEE_RATE),
      );
      setFeeRate(rate);

      // Conservative vsize estimate matching buildAndSignSweep.
      const inputCost = inputs
        .flatMap((g) => g.utxos.map(() => (g.account.type === "segwit" ? 68 : 148)))
        .reduce((a, b) => a + b, 0);
      const estVBytes = 11 + inputCost + 34;
      const fee = Math.max(estVBytes * rate, 250);
      const totalIn = inputs
        .flatMap((g) => g.utxos.map((u) => u.value))
        .reduce((a, b) => a + b, 0);
      setEstFee(fee);
      setEstNet(totalIn - fee);
    } catch (e) {
      setReviewError(e instanceof Error ? e.message : "Failed to load sweep details");
    } finally {
      setReviewLoading(false);
    }
  };

  useEffect(() => {
    if (step === "sweep" && !sweepInfo) {
      void loadReview();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  const totalIn = useMemo(
    () =>
      sweepInputs
        .flatMap((g) => g.utxos.map((u) => u.value))
        .reduce((a, b) => a + b, 0),
    [sweepInputs],
  );
  const sourceAddrCount = sweepInputs.length;

  const expectedTail = (newAddress ?? "").slice(-6).toUpperCase();
  const tailMatches =
    !!newAddress && confirmAddrTail.trim().toUpperCase() === expectedTail;

  const broadcastSweep = async () => {
    if (!newAddress || sweepInputs.length === 0) return;
    if (!tailMatches) return toast.error("Confirmation does not match");
    if (feeRate == null) return toast.error("Fee rate not loaded");

    setBusy(true);
    try {
      const built = await buildAndSignSweep({
        inputs: sweepInputs,
        destination: newAddress,
        feeRate,
      });
      const txid = await esplora.broadcast(built.hex);

      setSweepInfo({
        txid,
        amountSats: built.sendAmount,
        feeSats: built.feeSats,
      });
      try {
        localStorage.setItem(
          MIGRATION_RECEIPT_KEY,
          JSON.stringify({
            txid,
            destination: newAddress,
            amountSats: built.sendAmount,
            feeSats: built.feeSats,
            sourceCount: sourceAddrCount,
            completedAt: Date.now(),
          }),
        );
      } catch {
        /* receipt is informational only */
      }
      markMigrationDone();
      toast.success("Sweep broadcast — funds are on the way to your new wallet");
    } catch (e) {
      setSweepInfo({ error: e instanceof Error ? e.message : "Sweep failed" });
      toast.error(e instanceof Error ? e.message : "Sweep failed");
    } finally {
      setBusy(false);
    }
  };

  const skipSweepAndContinue = () => {
    // Used only when nothingToSweep OR after a failure the user can't get past.
    markMigrationDone();
    if (typeof window !== "undefined") window.location.reload();
  };

  const continueToWallet = () => {
    onDone?.();
    if (typeof window !== "undefined") window.location.reload();
  };

  const retrySweep = () => {
    setSweepInfo(null);
    setConfirmAddrTail("");
    void loadReview();
  };

  /* ─────────────────── render ─────────────────── */
  const currentIdx = STEPS.findIndex((s) => s.id === step);
  const nothingToSweep =
    step === "sweep" && !reviewLoading && !reviewError && sweepInputs.length === 0;

  return (
    <div className="mx-auto max-w-2xl">
      <Card className="border-amber-500/40 bg-amber-500/5">
        <CardHeader>
          <div className="flex items-center gap-2">
            <ShieldAlert className="h-5 w-5 text-amber-500" />
            <CardTitle className="text-base">
              Previous TEXITcoin wallet detected
            </CardTitle>
          </div>
          <CardDescription>
            We found encrypted keys left by an older TXC wallet that ran on this
            same URL. To protect your funds you must complete this migration
            before using the new wallet.
          </CardDescription>

          <ol className="mt-4 flex flex-wrap gap-x-4 gap-y-2 text-xs">
            {STEPS.map((s, i) => {
              const isCurrent = i === currentIdx;
              const isDone = i < currentIdx;
              return (
                <li
                  key={s.id}
                  className={`flex items-center gap-1.5 ${
                    isCurrent
                      ? "font-medium text-foreground"
                      : isDone
                        ? "text-emerald-600"
                        : "text-muted-foreground"
                  }`}
                >
                  {isDone ? (
                    <CheckCircle2 className="h-3.5 w-3.5" />
                  ) : (
                    <Circle className="h-3.5 w-3.5" />
                  )}
                  {i + 1}. {s.label}
                </li>
              );
            })}
          </ol>
        </CardHeader>

        <CardContent className="space-y-3">
          {/* Step 1 */}
          {step === "decrypt" && (
            <div className="space-y-3">
              <div className="space-y-2">
                <Label>Old wallet password</Label>
                <Input
                  type="password"
                  autoComplete="current-password"
                  value={oldPass}
                  onChange={(e) => setOldPass(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && !busy && decrypt()}
                  placeholder="Password used on the previous wallet"
                />
              </div>
              <div className="flex flex-wrap gap-2">
                <Button onClick={decrypt} disabled={busy || !oldPass}>
                  {busy ? (
                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  ) : (
                    <KeyRound className="mr-2 h-4 w-4" />
                  )}
                  Decrypt legacy keys
                </Button>
                <Button variant="ghost" onClick={discard} disabled={busy}>
                  <Trash2 className="mr-2 h-4 w-4" />
                  Discard old data
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                "Discard" permanently removes the old encrypted keys from this
                browser. Only do this if you already have your backup file.
              </p>
            </div>
          )}

          {/* Step 2 */}
          {step === "newpass" && decrypted && (
            <div className="space-y-3">
              <div className="rounded-md border border-border bg-background/60 p-3">
                <div className="mb-2 text-sm font-medium">
                  Recovered {decrypted.length} account
                  {decrypted.length === 1 ? "" : "s"}:
                </div>
                <ul className="space-y-1 text-xs">
                  {decrypted.map((d, i) => (
                    <li
                      key={i}
                      className="flex items-center justify-between gap-2"
                    >
                      <span className="truncate font-mono">
                        {d.legacyAddress ?? "(address unknown)"}
                        {d.addressMismatch && (
                          <span className="block font-sans text-destructive">
                            Warning: this key doesn't match the old address — funds there may not move. Keep your old backup.
                          </span>
                        )}
                      </span>
                      <span className="flex items-center gap-2">
                        {d.label && (
                          <span className="text-muted-foreground">{d.label}</span>
                        )}
                        <Badge variant="secondary" className="text-[10px]">
                          {d.type}
                        </Badge>
                      </span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="grid gap-2 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label>New vault password</Label>
                  <Input
                    type="password"
                    autoComplete="new-password"
                    value={newPass1}
                    onChange={(e) => setNewPass1(e.target.value)}
                    placeholder="At least 12 characters"
                  />
                </div>
                <div className="space-y-2">
                  <Label>Confirm</Label>
                  <Input
                    type="password"
                    autoComplete="new-password"
                    value={newPass2}
                    onChange={(e) => setNewPass2(e.target.value)}
                  />
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                <Button onClick={createVault} disabled={busy}>
                  {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  Create new wallet &amp; download backup
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                We'll generate a brand-new recovery seed, save your vault,
                immediately download an encrypted backup, and verify it
                decrypts before continuing.
              </p>
            </div>
          )}

          {/* Step 3 */}
          {step === "showseed" && newMnemonic && newAddress && challengeIdx && (
            <div className="space-y-3">
              <div className="rounded-md border border-amber-500/50 bg-background/60 p-3">
                <div className="mb-2 flex items-center justify-between">
                  <div className="text-xs font-medium uppercase tracking-wide text-amber-600">
                    New recovery phrase — write it down
                  </div>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setSeedVisible((v) => !v)}
                  >
                    {seedVisible ? (
                      <>
                        <EyeOff className="mr-1 h-3.5 w-3.5" /> Hide
                      </>
                    ) : (
                      <>
                        <Eye className="mr-1 h-3.5 w-3.5" /> Show
                      </>
                    )}
                  </Button>
                </div>
                {seedVisible ? (
                  <div className="grid grid-cols-3 gap-2 font-mono text-sm sm:grid-cols-4">
                    {newMnemonic.split(" ").map((w, i) => (
                      <div
                        key={i}
                        className="rounded border border-border bg-muted/40 px-2 py-1"
                      >
                        <span className="mr-1 text-xs text-muted-foreground">
                          {i + 1}.
                        </span>
                        {w}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="rounded border border-dashed border-border bg-muted/20 p-4 text-center text-xs text-muted-foreground">
                    Phrase hidden. Click Show to reveal.
                  </div>
                )}
                <div className="mt-3 text-xs text-muted-foreground">
                  Sweep destination (your new SegWit address):{" "}
                  <span className="break-all font-mono">{newAddress}</span>
                </div>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" onClick={downloadSeed}>
                    <Download className="mr-2 h-3.5 w-3.5" /> Download recovery
                    file
                  </Button>
                  <Button size="sm" variant="ghost" onClick={copySeed}>
                    <Copy className="mr-2 h-3.5 w-3.5" /> Copy
                  </Button>
                </div>
              </div>


              <div className="flex flex-wrap gap-2">
                <Button
                  onClick={() => {
                    setChallengeIdx(pickIndices(3, newMnemonic.split(" ").length));
                    setChallengeAnswers(["", "", ""]);
                    setStep("confirm");
                  }}
                >
                  I've written it down — continue
                </Button>
              </div>
            </div>
          )}

          {/* Step 4: confirm words */}
          {step === "confirm" && newMnemonic && challengeIdx && (
            <div className="space-y-3">
              <div className="rounded-md border border-border bg-background/60 p-3">
                <div className="mb-2 text-sm font-medium">
                  Confirm you saved your recovery phrase
                </div>
                <p className="mb-3 text-xs text-muted-foreground">
                  Type the requested words from your phrase to continue. If you
                  need to re-check, go back to the previous step.
                </p>
                <div className="grid gap-2 sm:grid-cols-3">
                  {challengeIdx.map((idx, i) => {
                    const words = newMnemonic.split(" ");
                    const expected = (words[idx] ?? "").toLowerCase();
                    const value = challengeAnswers[i] ?? "";
                    const good =
                      value.trim().toLowerCase() === expected && value !== "";
                    return (
                      <div key={i} className="space-y-1">
                        <Label className="text-xs">Word #{idx + 1}</Label>
                        <Input
                          value={value}
                          onChange={(e) => {
                            const next = [...challengeAnswers];
                            next[i] = e.target.value;
                            setChallengeAnswers(next);
                          }}
                          className={
                            good
                              ? "border-emerald-500/60 font-mono"
                              : "font-mono"
                          }
                          autoComplete="off"
                          spellCheck={false}
                        />
                      </div>
                    );
                  })}
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  className="mt-2"
                  onClick={regenChallenge}
                >
                  <RefreshCw className="mr-1 h-3.5 w-3.5" /> Ask different words
                </Button>
              </div>

              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  onClick={() => {
                    setSeedVisible(true);
                    setStep("showseed");
                  }}
                >
                  Back to phrase
                </Button>
                <Button
                  onClick={() => setStep("sweep")}
                  disabled={!challengePassed}
                >
                  <ArrowRightLeft className="mr-2 h-4 w-4" />
                  Continue to sweep review
                </Button>
              </div>
            </div>
          )}

          {/* Step 4 */}
          {step === "sweep" && (
            <div className="space-y-3">
              {/* Review (pre-broadcast) */}
              {!sweepInfo && (
                <>
                  {reviewLoading && (
                    <div className="flex items-center gap-2 text-sm text-muted-foreground">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Loading UTXOs &amp; fee rates…
                    </div>
                  )}

                  {reviewError && !reviewLoading && (
                    <div className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm">
                      <div className="font-medium text-destructive">
                        Couldn't load sweep details
                      </div>
                      <div className="mt-1">{reviewError}</div>
                      <Button
                        size="sm"
                        variant="outline"
                        className="mt-3"
                        onClick={loadReview}
                      >
                        <RefreshCw className="mr-2 h-3.5 w-3.5" /> Retry
                      </Button>
                    </div>
                  )}

                  {nothingToSweep && (
                    <div className="rounded-md border border-border bg-background/60 p-3 text-sm">
                      No confirmed funds were found in the recovered accounts.
                      Your new wallet is ready — continue to unlock it.
                      <div className="mt-3 flex flex-wrap gap-2">
                        <Button size="sm" onClick={skipSweepAndContinue}>
                          Continue to wallet
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={loadReview}
                        >
                          <RefreshCw className="mr-2 h-3.5 w-3.5" /> Check again
                        </Button>
                      </div>
                    </div>
                  )}

                  {!reviewLoading &&
                    !reviewError &&
                    sweepInputs.length > 0 &&
                    feeRate != null &&
                    estFee != null &&
                    estNet != null && (
                      <>
                        <div className="rounded-md border border-border bg-background/60 p-3 text-sm">
                          <div className="mb-2 text-sm font-medium">
                            Review sweep transaction
                          </div>
                          <dl className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-1 text-xs">
                            <dt className="text-muted-foreground">From:</dt>
                            <dd>
                              {sourceAddrCount} address
                              {sourceAddrCount === 1 ? "" : "es"} ·{" "}
                              <strong>{formatTxc(totalIn)}</strong>{" "}
                              confirmed
                            </dd>
                            <dt className="text-muted-foreground">To:</dt>
                            <dd className="break-all font-mono">{newAddress}</dd>
                            <dt className="text-muted-foreground">Fee rate:</dt>
                            <dd>{feeRate} sat/vB</dd>
                            <dt className="text-muted-foreground">
                              Estimated fee:
                            </dt>
                            <dd>{estFee.toLocaleString()} sat</dd>
                            <dt className="text-muted-foreground">
                              Net to new wallet:
                            </dt>
                            <dd>
                              <strong>{formatTxc(estNet)}</strong>
                            </dd>
                          </dl>
                          <Button
                            size="sm"
                            variant="ghost"
                            className="mt-3"
                            onClick={loadReview}
                          >
                            <RefreshCw className="mr-2 h-3.5 w-3.5" /> Refresh
                          </Button>
                        </div>

                        <div className="rounded-md border border-amber-500/40 bg-background/60 p-3">
                          <Label className="text-xs">
                            To confirm, type the last 6 characters of your new
                            address ({" "}
                            <span className="font-mono">{expectedTail}</span> ):
                          </Label>
                          <Input
                            className="mt-1 font-mono uppercase"
                            value={confirmAddrTail}
                            onChange={(e) =>
                              setConfirmAddrTail(e.target.value)
                            }
                            autoComplete="off"
                            spellCheck={false}
                            maxLength={12}
                          />
                          <div className="mt-3 flex flex-wrap gap-2">
                            <Button
                              onClick={broadcastSweep}
                              disabled={busy || !tailMatches}
                            >
                              {busy && (
                                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                              )}
                              <ArrowRightLeft className="mr-2 h-4 w-4" />
                              Broadcast sweep
                            </Button>
                          </div>
                          <p className="mt-2 text-xs text-muted-foreground">
                            This is the only irreversible step. Once broadcast,
                            your coins move on-chain to the new address.
                          </p>
                        </div>
                      </>
                    )}
                </>
              )}

              {/* Success */}
              {sweepInfo?.txid && (
                <div className="rounded-md border border-emerald-500/40 bg-emerald-500/5 p-3 text-sm">
                  <div className="mb-1 font-medium text-emerald-600">
                    Sweep broadcast
                  </div>
                  <div>
                    Sent{" "}
                    <strong>
                      {formatTxc(sweepInfo.amountSats ?? 0)}
                    </strong>{" "}
                    to your new wallet (fee {sweepInfo.feeSats} sats).
                  </div>
                  <div className="mt-1 break-all font-mono text-xs">
                    {sweepInfo.txid}
                  </div>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <a
                      href={`${TXC_EXPLORER_TX}${sweepInfo.txid}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center text-xs text-primary underline"
                    >
                      View on explorer{" "}
                      <ExternalLink className="ml-1 h-3 w-3" />
                    </a>
                    <Button size="sm" onClick={continueToWallet}>
                      Continue to wallet
                    </Button>
                  </div>
                </div>
              )}

              {/* Failure */}
              {sweepInfo?.error && (
                <div className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm">
                  <div className="font-medium text-destructive">
                    Sweep failed
                  </div>
                  <div className="mt-1">{sweepInfo.error}</div>
                  <div className="mt-1 text-xs text-muted-foreground">
                    Your new wallet was still created and backed up. You can
                    retry, or continue and sweep from the wallet UI later.
                  </div>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button size="sm" variant="outline" onClick={retrySweep}>
                      Retry sweep
                    </Button>
                    <Button size="sm" onClick={skipSweepAndContinue}>
                      Skip &amp; continue to wallet
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
