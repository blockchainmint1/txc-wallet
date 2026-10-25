// Slim card shown on the UNLOCK screen when:
//   - a vault already exists on this device, AND
//   - legacy TXC wallet data was also found at this origin.
//
// In that case the user already owns a wallet here, so we don't hijack the
// flow — we just offer to merge the recovered legacy WIFs into their
// existing vault. The full takeover migration (new seed + sweep) lives in
// MigrationScreen and is only used when there is no vault yet.

import { useEffect, useState } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { KeyRound, Loader2, ShieldAlert, Trash2 } from "lucide-react";
import {
  hasLegacyWalletData,
  decryptLegacyFromLocalStorage,
  wipeLegacyWalletData,
  type LegacyImportItem,
} from "@/lib/txc/legacy-import";
import {
  isMigrationDone,
  markMigrationDone,
} from "@/lib/txc/legacy-detect";
import { hasVault } from "@/lib/txc/storage";

interface Props {
  /**
   * Add already-decrypted legacy items into an existing vault using its
   * current passphrase. Returns the count actually added (dups skipped).
   */
  onAddToVault: (
    passphrase: string,
    items: { wif: string; label?: string; type?: "legacy" | "segwit" }[],
  ) => Promise<number>;
  /** Called after successful migration so the parent can refresh. */
  onMigrated?: () => void;
}

export function LegacyMigrationCard({ onAddToVault, onMigrated }: Props) {
  const [shouldRender, setShouldRender] = useState(false);
  const [oldPass, setOldPass] = useState("");
  const [vaultPass, setVaultPass] = useState("");
  const [busy, setBusy] = useState(false);
  const [decrypted, setDecrypted] = useState<LegacyImportItem[] | null>(null);

  useEffect(() => {
    setShouldRender(hasLegacyWalletData() && !isMigrationDone() && hasVault());
  }, []);

  if (!shouldRender) return null;

  const decrypt = async () => {
    if (!oldPass) return toast.error("Enter the old wallet password");
    setBusy(true);
    try {
      const items = await decryptLegacyFromLocalStorage(oldPass);
      if (items.length === 0) throw new Error("No keys recovered");
      setDecrypted(items);
      toast.success(`Recovered ${items.length} account${items.length === 1 ? "" : "s"}`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Decryption failed");
    } finally {
      setBusy(false);
    }
  };

  const finalize = async () => {
    if (!decrypted) return;
    if (!vaultPass) return toast.error("Enter your current vault password");
    setBusy(true);
    try {
      const added = await onAddToVault(
        vaultPass,
        decrypted.map((d) => ({ wif: d.wif, label: d.label, type: d.type })),
      );
      toast.success(`Added ${added} account${added === 1 ? "" : "s"} to your vault`);
      markMigrationDone();
      setShouldRender(false);
      onMigrated?.();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Migration failed");
    } finally {
      setBusy(false);
    }
  };

  const cleanup = () => {
    if (
      typeof window !== "undefined" &&
      !window.confirm("Discard the old wallet data on this device? This cannot be undone.")
    )
      return;
    wipeLegacyWalletData();
    markMigrationDone();
    setShouldRender(false);
    toast.success("Old wallet data removed");
  };

  return (
    <Card className="mb-6 border-amber-500/40 bg-amber-500/5">
      <CardHeader>
        <div className="flex items-center gap-2">
          <ShieldAlert className="h-5 w-5 text-amber-500" />
          <CardTitle className="text-base">Previous wallet data detected</CardTitle>
        </div>
        <CardDescription>
          We found encrypted keys left by an older TXC wallet at this URL. You
          can merge them into your existing vault, or discard them.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {!decrypted && (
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
            <div className="flex flex-wrap gap-2">
              <Button onClick={decrypt} disabled={busy || !oldPass}>
                {busy ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                ) : (
                  <KeyRound className="mr-2 h-4 w-4" />
                )}
                Decrypt legacy keys
              </Button>
              <Button variant="ghost" onClick={cleanup} disabled={busy}>
                <Trash2 className="mr-2 h-4 w-4" />
                Discard old data
              </Button>
            </div>
          </div>
        )}

        {decrypted && (
          <div className="space-y-3">
            <div className="rounded-md border border-border bg-background/60 p-3">
              <div className="mb-2 text-sm font-medium">
                Recovered {decrypted.length} account{decrypted.length === 1 ? "" : "s"}:
              </div>
              <ul className="space-y-1 text-xs">
                {decrypted.map((d, i) => (
                  <li key={i} className="flex items-center justify-between gap-2">
                    <span className="truncate font-mono">
                      {d.legacyAddress ?? "(address unknown)"}
                        {d.addressMismatch && (
                          <span className="block font-sans text-destructive">
                            Warning: this key doesn't match the old address — funds there may not move. Keep your old backup.
                          </span>
                        )}
                    </span>
                    <span className="flex items-center gap-2">
                      {d.label && <span className="text-muted-foreground">{d.label}</span>}
                      <Badge variant="secondary" className="text-[10px]">
                        {d.type}
                      </Badge>
                    </span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="space-y-2">
              <Label>Your current vault password</Label>
              <Input
                type="password"
                autoComplete="current-password"
                value={vaultPass}
                onChange={(e) => setVaultPass(e.target.value)}
                placeholder="Used to unlock this wallet"
              />
            </div>

            <div className="flex flex-wrap gap-2">
              <Button onClick={finalize} disabled={busy}>
                {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Add to vault
              </Button>
              <Button variant="ghost" onClick={() => setDecrypted(null)} disabled={busy}>
                Back
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              After import, sweep funds to a fresh address you control. The old
              site's signing code is no longer trustworthy.
            </p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
