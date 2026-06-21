import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Copy, Download, Eye, EyeOff, KeyRound, Loader2, ShieldAlert } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";

import type { AccountKey } from "@/lib/txc/wallet";
import { copySensitive } from "@/lib/txc/clipboard";
import { TokenAllowlistPanel } from "@/components/wallet/tokens/TokenAllowlistPanel";

export function SettingsDialog({
  open,
  onOpenChange,
  accounts,
  onChangePassphrase,
  onDownloadBackup,
  onRevealWif,
  onRevealXpubs,
  initialTab,
  initialAddress,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  accounts: AccountKey[];
  onChangePassphrase: (current: string, next: string) => Promise<void>;
  onDownloadBackup: () => void;
  onRevealWif: (passphrase: string, address: string) => Promise<string>;
  onRevealXpubs: (passphrase: string) => Promise<{ label: string; legacy: string; segwit: string }[]>;
  initialTab?: "backup" | "passphrase" | "reveal" | "xpub" | "tokens";
  initialAddress?: string;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Wallet settings</DialogTitle>
          <DialogDescription>
            Manage your encrypted vault. Everything here stays in this browser.
          </DialogDescription>
        </DialogHeader>

        <Tabs defaultValue={initialTab ?? "backup"} key={`${open}-${initialTab ?? "backup"}-${initialAddress ?? ""}`}>
          <TabsList className="grid w-full grid-cols-5">
            <TabsTrigger value="backup">Backup</TabsTrigger>
            <TabsTrigger value="passphrase">Passphrase</TabsTrigger>
            <TabsTrigger value="reveal">Private key</TabsTrigger>
            <TabsTrigger value="xpub">Xpub</TabsTrigger>
            <TabsTrigger value="tokens">Tokens</TabsTrigger>
          </TabsList>

          <TabsContent value="backup" className="pt-4">
            <BackupPanel onDownload={onDownloadBackup} />
          </TabsContent>
          <TabsContent value="passphrase" className="pt-4">
            <PassphrasePanel onChange={onChangePassphrase} />
          </TabsContent>
          <TabsContent value="reveal" className="pt-4">
            <RevealPanel
              accounts={accounts}
              onReveal={onRevealWif}
              initialAddress={initialAddress}
            />
          </TabsContent>
          <TabsContent value="xpub" className="pt-4 max-h-[60vh] overflow-y-auto">
            <XpubPanel onReveal={onRevealXpubs} />
          </TabsContent>
          <TabsContent value="tokens" className="pt-4 max-h-[60vh] overflow-y-auto">
            <TokenAllowlistPanel />
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}

function BackupPanel({ onDownload }: { onDownload: () => void }) {
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        Download the encrypted vault as a JSON file. It contains your seed and imported keys, all encrypted with your
        passphrase — anyone who restores it will need the passphrase to use it.
      </p>
      <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-700 dark:text-amber-300">
        <strong>Reminder:</strong> A backup is only as strong as your passphrase. Use a long, unique one and keep the file somewhere you trust.
      </div>
      <Button
        className="w-full"
        onClick={() => {
          try {
            onDownload();
            toast.success("Backup file saved");
          } catch (e) {
            toast.error(e instanceof Error ? e.message : "Backup failed");
          }
        }}
      >
        <Download className="mr-2 h-4 w-4" /> Download encrypted backup
      </Button>
    </div>
  );
}

function PassphrasePanel({ onChange }: { onChange: (current: string, next: string) => Promise<void> }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (!current || !next) return;
    if (next.length < 12) {
      toast.error("New passphrase must be at least 12 characters");
      return;
    }
    if (next !== confirm) {
      toast.error("New passphrases don't match");
      return;
    }
    setBusy(true);
    try {
      await onChange(current, next);
      toast.success("Passphrase changed");
      setCurrent("");
      setNext("");
      setConfirm("");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not change passphrase");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        Re-encrypts your vault under a new passphrase. The old one stops working immediately.
      </p>
      <div>
        <Label htmlFor="cur" className="text-xs">Current passphrase</Label>
        <Input id="cur" type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoFocus />
      </div>
      <div>
        <Label htmlFor="new" className="text-xs">New passphrase (min 12)</Label>
        <Input id="new" type="password" value={next} onChange={(e) => setNext(e.target.value)} />
      </div>
      <div>
        <Label htmlFor="cfm" className="text-xs">Confirm new passphrase</Label>
        <Input id="cfm" type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
      </div>
      <Button className="w-full" disabled={busy || !current || !next || !confirm} onClick={submit}>
        {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
        <KeyRound className="mr-2 h-4 w-4" /> Change passphrase
      </Button>
    </div>
  );
}

function RevealPanel({
  accounts,
  onReveal,
  initialAddress,
}: {
  accounts: AccountKey[];
  onReveal: (passphrase: string, address: string) => Promise<string>;
  initialAddress?: string;
}) {
  const [addr, setAddr] = useState(initialAddress ?? accounts[0]?.address ?? "");
  const [pass, setPass] = useState("");
  const [wif, setWif] = useState<string | null>(null);
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);

  // Clear anything sensitive when the picker changes.
  useEffect(() => {
    setWif(null);
    setShow(false);
  }, [addr]);

  // Auto-clear from memory after 60 seconds.
  useEffect(() => {
    if (!wif) return;
    const t = window.setTimeout(() => {
      setWif(null);
      setShow(false);
      toast.message("Private key hidden", { description: "Auto-cleared after 1 minute." });
    }, 60_000);
    return () => window.clearTimeout(t);
  }, [wif]);

  const reveal = async () => {
    if (!addr || !pass) return;
    setBusy(true);
    try {
      const out = await onReveal(pass, addr);
      setWif(out);
      setShow(false);
      setPass("");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Wrong passphrase");
    } finally {
      setBusy(false);
    }
  };

  const account = accounts.find((a) => a.address === addr);

  return (
    <div className="space-y-3">
      <div className="rounded-md border border-destructive/50 bg-destructive/10 p-3 text-xs text-destructive">
        <div className="flex items-start gap-2">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            Anyone with this WIF can spend everything at that address. Never paste it into a website, app, or chat you don't fully trust.
          </div>
        </div>
      </div>

      <div>
        <Label className="text-xs">Account</Label>
        <Select value={addr} onValueChange={setAddr}>
          <SelectTrigger>
            <SelectValue placeholder="Pick an account" />
          </SelectTrigger>
          <SelectContent>
            {accounts.map((a) => (
              <SelectItem key={a.address} value={a.address}>
                <span className="mr-2">{a.label}</span>
                <span className="font-mono text-[10px] text-muted-foreground">
                  {a.address.slice(0, 10)}…{a.address.slice(-6)}
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {account && (
          <div className="mt-1 flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <Badge variant="outline" className={account.type === "segwit"
              ? "border-emerald-500/40 text-emerald-600 dark:text-emerald-400"
              : "border-amber-500/40 text-amber-700 dark:text-amber-400"}>
              {account.type === "segwit" ? "SegWit" : "Legacy"}
            </Badge>
            <span className="truncate font-mono">{account.address}</span>
          </div>
        )}
      </div>

      <label className="flex items-start gap-2 text-xs text-muted-foreground">
        <input
          type="checkbox"
          checked={acknowledged}
          onChange={(e) => setAcknowledged(e.target.checked)}
          className="mt-0.5"
        />
        <span>I am alone, no one is watching my screen, and I have not screen-shared this tab.</span>
      </label>

      {!wif ? (
        <>
          <div>
            <Label htmlFor="rp" className="text-xs">Vault passphrase</Label>
            <Input
              id="rp"
              type="password"
              value={pass}
              onChange={(e) => setPass(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && acknowledged && pass && addr && reveal()}
            />
          </div>
          <Button className="w-full" disabled={busy || !pass || !addr || !acknowledged} onClick={reveal}>
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            <Eye className="mr-2 h-4 w-4" /> Reveal private key (WIF)
          </Button>
        </>
      ) : (
        <div className="space-y-2 rounded-md border border-border bg-muted/30 p-3">
          <div className="flex items-center justify-between">
            <Label className="text-xs">Private key (WIF, compressed)</Label>
            <Button size="sm" variant="ghost" onClick={() => setShow((s) => !s)}>
              {show ? <EyeOff className="mr-1 h-3.5 w-3.5" /> : <Eye className="mr-1 h-3.5 w-3.5" />}
              {show ? "Hide" : "Show"}
            </Button>
          </div>
          <div className="break-all rounded bg-background p-2 font-mono text-xs">
            {show ? wif : "•".repeat(Math.min(52, wif.length))}
          </div>
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="outline"
              className="flex-1"
              onClick={async () => {
                await copySensitive(wif);
                toast.success("Copied — clipboard will auto-clear");
              }}
            >
              Copy
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setWif(null);
                setShow(false);
              }}
            >
              Hide now
            </Button>
          </div>
          <p className="text-[10px] text-muted-foreground">
            Auto-hides after 1 minute.
          </p>
        </div>
      )}
    </div>
  );
}

function XpubPanel({
  onReveal,
}: {
  onReveal: (passphrase: string) => Promise<{ label: string; legacy: string; segwit: string }[]>;
}) {
  const [pass, setPass] = useState("");
  const [busy, setBusy] = useState(false);
  const [xpubs, setXpubs] = useState<{ label: string; legacy: string; segwit: string }[] | null>(null);

  const reveal = async () => {
    if (!pass) return;
    setBusy(true);
    try {
      const out = await onReveal(pass);
      setXpubs(out);
      setPass("");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Wrong passphrase");
    } finally {
      setBusy(false);
    }
  };

  const copy = async (val: string) => {
    try {
      await navigator.clipboard.writeText(val);
      toast.success("Xpub copied");
    } catch {
      toast.error("Copy failed");
    }
  };

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        Account-level extended public keys (BIP44 for legacy <code>T…</code> and BIP84 for SegWit <code>txc1q…</code>).
        Import these into a watch-only wallet to monitor balances without exposing your seed.
      </p>
      <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-700 dark:text-amber-300">
        <strong>Privacy note:</strong> An xpub reveals every address derived from this account — past and future.
        Don't post it publicly.
      </div>

      {!xpubs ? (
        <>
          <div>
            <Label htmlFor="xpass" className="text-xs">Vault passphrase</Label>
            <Input
              id="xpass"
              type="password"
              value={pass}
              onChange={(e) => setPass(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && pass && reveal()}
            />
          </div>
          <Button className="w-full" disabled={busy || !pass} onClick={reveal}>
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            <Eye className="mr-2 h-4 w-4" /> Reveal extended public keys
          </Button>
        </>
      ) : (
        <div className="space-y-4">
          {xpubs.map((x) => (
            <div key={x.label} className="space-y-2 rounded-md border border-border bg-muted/30 p-3">
              <div className="text-sm font-medium">{x.label}</div>
              <XpubRow label="Legacy (BIP44, m/44'/696969'/0')" value={x.legacy} onCopy={copy} />
              <XpubRow label="SegWit (BIP84, m/84'/696969'/0')" value={x.segwit} onCopy={copy} />
            </div>
          ))}
          <Button variant="ghost" size="sm" className="w-full" onClick={() => setXpubs(null)}>
            Hide
          </Button>
        </div>
      )}
    </div>
  );
}

function XpubRow({ label, value, onCopy }: { label: string; value: string; onCopy: (v: string) => void }) {
  return (
    <div>
      <div className="flex items-center justify-between">
        <Label className="text-[11px] text-muted-foreground">{label}</Label>
        <Button size="sm" variant="ghost" className="h-6 px-2" onClick={() => onCopy(value)}>
          <Copy className="mr-1 h-3 w-3" /> Copy
        </Button>
      </div>
      <div className="break-all rounded bg-background p-2 font-mono text-[11px]">{value}</div>
    </div>
  );
}
