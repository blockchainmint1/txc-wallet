import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Copy, ExternalLink, Loader2, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { addressBalanceSats, esplora, type AddressInfo } from "@/lib/txc/esplora";
import { TXC_DERIVATION_BASE, TXC_EXPLORER_ADDR } from "@/lib/txc/network";
import { formatTxc } from "@/lib/txc/units";
import { parseExactPath, type PublicPathBrowser } from "@/lib/txc/derivation-path";
import type { AddressType } from "@/lib/txc/wallet";
import { toast } from "sonner";

export type BrowsePath = (password: string, seedKey: string, path: string, type: AddressType) => Promise<PublicPathBrowser>;

export function DerivationPathDialog({ open, onOpenChange, seeds, initialSeed, onBrowse }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  seeds: { key: string; label: string }[];
  initialSeed?: string;
  onBrowse: BrowsePath;
}) {
  const [seed, setSeed] = useState("");
  const [path, setPath] = useState(`${TXC_DERIVATION_BASE}/0`);
  const [type, setType] = useState<AddressType>("legacy");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [browser, setBrowser] = useState<PublicPathBrowser | null>(null);
  const [result, setResult] = useState<{ path: string; address: string; index: number; type: AddressType } | null>(null);
  const [info, setInfo] = useState<AddressInfo | null>(null);
  const [balanceError, setBalanceError] = useState("");
  const [loadingBalance, setLoadingBalance] = useState(false);
  const generation = useRef(0);

  useEffect(() => {
    generation.current += 1;
    setPassword(""); setBrowser(null); setResult(null); setInfo(null); setError(""); setBusy(false);
    if (open) setSeed(seeds.find((s) => s.key === initialSeed)?.key ?? seeds[0]?.key ?? "");
  }, [open, initialSeed]);

  useEffect(() => {
    let cancelled = false;
    setInfo(null); setBalanceError("");
    if (!result) return;
    setLoadingBalance(true);
    esplora.addressInfo(result.address).then((value) => {
      if (!cancelled) setInfo(value);
    }).catch(() => {
      if (!cancelled) setBalanceError("Balance unavailable. You can still check this address on the explorer.");
    }).finally(() => { if (!cancelled) setLoadingBalance(false); });
    return () => { cancelled = true; };
  }, [result]);

  const browse = async () => {
    const request = ++generation.current;
    setBusy(true); setError(""); setResult(null); setBrowser(null);
    try {
      const normalized = parseExactPath(path);
      const value = await onBrowse(password, seed, normalized.path, type);
      if (request !== generation.current) return;
      setBrowser(value); setResult({ ...value, type }); setPath(value.path);
    } catch (e) {
      if (request === generation.current) setError(e instanceof Error ? e.message : "Could not browse this path.");
    } finally {
      if (request === generation.current) { setBusy(false); setPassword(""); }
    }
  };
  const move = (delta: number) => {
    if (!browser?.at || !result) return;
    try {
      const index = result.index + delta;
      const next = browser.at(index);
      setResult({ ...next, index, type: result.type }); setPath(next.path);
    } catch (e) { setError(e instanceof Error ? e.message : "Could not derive this address."); }
  };
  const balance = info ? addressBalanceSats(info) : null;

  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent className="max-w-xl max-h-[90dvh] overflow-y-auto">
      <DialogHeader>
        <DialogTitle>Browse derivation path</DialogTitle>
        <DialogDescription>Read-only · No addresses added · No funds moved</DialogDescription>
      </DialogHeader>
      <form className="space-y-4 min-w-0" onSubmit={(e) => { e.preventDefault(); void browse(); }}>
        <div className="space-y-2">
          <Label htmlFor="path-seed">Wallet</Label>
          <Select value={seed} onValueChange={setSeed} disabled={busy}>
            <SelectTrigger id="path-seed" className="w-full"><SelectValue placeholder="Select a seed wallet" /></SelectTrigger>
            <SelectContent>{seeds.map((s) => <SelectItem key={s.key} value={s.key}>{s.label}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        <div className="space-y-2">
          <Label htmlFor="exact-path">Exact path</Label>
          <Input id="exact-path" className="font-mono" value={path} onChange={(e) => setPath(e.target.value)} disabled={busy} autoComplete="off" spellCheck={false} />
        </div>
        <div className="space-y-2">
          <Label>Address type</Label>
          <Tabs value={type} onValueChange={(v) => { if (v === "legacy" || v === "segwit") setType(v); }}>
            <TabsList className="w-full"><TabsTrigger value="legacy" disabled={busy} className="flex-1">Legacy</TabsTrigger><TabsTrigger value="segwit" disabled={busy} className="flex-1">SegWit</TabsTrigger></TabsList>
          </Tabs>
        </div>
        <div className="space-y-2">
          <Label htmlFor="path-password">Wallet password</Label>
          <Input id="path-password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} disabled={busy} autoComplete="off" />
        </div>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <Button type="submit" className="w-full" disabled={busy || !password || !seed || !path}>
          {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Search className="mr-2 h-4 w-4" />}Browse
        </Button>
      </form>
      {result && <section className="min-w-0 border-t border-border pt-4 space-y-3" aria-label="Derived address">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-muted-foreground">{result.type === "legacy" ? "Legacy" : "SegWit"} · Index {result.index}</span>
          <div className="flex gap-1">
            <Button variant="outline" size="icon" aria-label="Previous address" title="Previous address" disabled={!browser?.at || result.index === 0} onClick={() => move(-1)}><ArrowLeft className="h-4 w-4" /></Button>
            <Button variant="outline" size="icon" aria-label="Next address" title="Next address" disabled={!browser?.at || result.index === 2147483647} onClick={() => move(1)}><ArrowRight className="h-4 w-4" /></Button>
          </div>
        </div>
        <p className="font-mono text-xs break-all">{result.path}</p>
        <div className="flex items-start gap-2">
          <p className="min-w-0 flex-1 font-mono text-sm break-all">{result.address}</p>
          <Button variant="ghost" size="icon" aria-label="Copy address" title="Copy address" onClick={() => { void navigator.clipboard.writeText(result.address).then(() => toast.success("Address copied")).catch(() => toast.error("Could not copy address")); }}><Copy className="h-4 w-4" /></Button>
          <Button variant="ghost" size="icon" asChild><a href={TXC_EXPLORER_ADDR(result.address)} target="_blank" rel="noopener noreferrer" aria-label="View address on explorer" title="View address on explorer"><ExternalLink className="h-4 w-4" /></a></Button>
        </div>
        {loadingBalance ? <p className="text-sm text-muted-foreground flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" />Checking balance…</p> : balance && info ? <dl className="grid grid-cols-2 gap-3 text-sm">
          <div><dt className="text-muted-foreground">Confirmed</dt><dd className="font-semibold break-words">{formatTxc(balance.confirmed)}</dd></div>
          <div><dt className="text-muted-foreground">Pending change</dt><dd className="break-words">{formatTxc(balance.unconfirmed)}</dd></div>
          <div><dt className="text-muted-foreground">Confirmed transactions</dt><dd>{info.chain_stats.tx_count}</dd></div>
          <div><dt className="text-muted-foreground">Pending transactions</dt><dd>{info.mempool_stats.tx_count}</dd></div>
        </dl> : <p role="status" className="text-sm text-muted-foreground">{balanceError}</p>}
      </section>}
    </DialogContent>
  </Dialog>;
}