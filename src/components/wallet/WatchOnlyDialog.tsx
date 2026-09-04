import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Eye, Loader2, RefreshCw, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";

import { QrScanButton } from "@/components/wallet/QrScanButton";
import { addWatchAddress, removeWatchAddress, useWatchAddresses } from "@/lib/txc/watch";
import { validateTxcAddress } from "@/lib/txc/wallet";
import { addressBalanceSats, esplora } from "@/lib/txc/esplora";
import { formatTxc } from "@/lib/txc/units";
import { TXC_EXPLORER_ADDR } from "@/lib/txc/network";
import { lookupColdCoin } from "@/lib/csc.functions";

/** Six alphanumeric characters, exactly as printed on a Cold Storage Coin. */
function looksLikeAssetId(raw: string): boolean {
  return /^[0-9A-Za-z]{6}$/.test(raw.trim());
}

export function WatchOnlyDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const watched = useWatchAddresses();
  const [value, setValue] = useState("");
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const [balances, setBalances] = useState<Record<string, number | null>>({});
  const [loadingBalances, setLoadingBalances] = useState(false);

  const refresh = useCallback(async () => {
    if (watched.length === 0) return;
    setLoadingBalances(true);
    const next: Record<string, number | null> = {};
    for (const w of watched) {
      try {
        const info = await esplora.addressInfo(w.address);
        next[w.address] = addressBalanceSats(info).total;
      } catch {
        next[w.address] = null;
      }
    }
    setBalances(next);
    setLoadingBalances(false);
  }, [watched]);

  useEffect(() => {
    if (open) void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, watched.length]);

  const add = async (raw?: string) => {
    const input = (raw ?? value).trim();
    if (!input) return;
    setBusy(true);
    try {
      // 1) Cold Storage Coin Asset ID → registry lookup.
      if (looksLikeAssetId(input)) {
        const coin = await lookupColdCoin({ data: { key: input } });
        if (coin.error) throw new Error(coin.error);
        if (!coin.authentic || !coin.address) {
          throw new Error(`Asset ID ${input} isn't in the Cold Storage Coins registry`);
        }
        if (coin.chain && coin.chain.toLowerCase() !== "txc") {
          throw new Error(`That coin holds ${coin.chain.toUpperCase()}, not TEXITcoin`);
        }
        addWatchAddress({
          address: coin.address,
          label: label.trim() || `Coin ${coin.assetId ?? input}`,
          assetId: coin.assetId ?? input,
          source: coin.description ?? "Cold Storage Coin",
        });
        toast.success(`Watching Cold Storage Coin ${coin.assetId ?? input}`);
      } else {
        // 2) Plain address (possibly from a QR or payment URI).
        const addr = input.replace(/^[a-zA-Z][a-zA-Z0-9+\-.]*:/, "").split("?")[0].trim();
        if (!(await validateTxcAddress(addr))) {
          throw new Error("That doesn't look like a TEXITcoin address or a 6-character Asset ID");
        }
        // A scanned coin key may also be registered — enrich when it is.
        const coin = await lookupColdCoin({ data: { key: addr } }).catch(() => null);
        addWatchAddress({
          address: addr,
          label: label.trim() || (coin?.assetId ? `Coin ${coin.assetId}` : `Watch ${addr.slice(0, 8)}`),
          assetId: coin?.assetId ?? undefined,
          source: coin?.authentic ? coin.description ?? "Cold Storage Coin" : undefined,
        });
        toast.success("Address added to your watch list");
      }
      setValue("");
      setLabel("");
      void refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not add that address");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Watch-only addresses</DialogTitle>
          <DialogDescription>
            Track a balance without holding the key — scan a QR, paste an address, or type the 6-character
            Asset ID printed on a Cold Storage Coin.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div>
            <Label htmlFor="watch-input" className="text-xs">Address, coin QR, or Asset ID</Label>
            <div className="flex gap-2">
              <Input
                id="watch-input"
                value={value}
                placeholder="T… address or 6-char Asset ID"
                onChange={(e) => setValue(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && !busy && add()}
                className="font-mono"
              />
              <QrScanButton title="Scan a coin QR" onResult={(text) => { setValue(text); void add(text); }} />
            </div>
          </div>
          <div>
            <Label htmlFor="watch-label" className="text-xs">Name (optional)</Label>
            <Input
              id="watch-label"
              value={label}
              placeholder="Cold coin in the safe"
              onChange={(e) => setLabel(e.target.value)}
            />
          </div>
          <Button className="w-full" disabled={busy || !value.trim()} onClick={() => add()}>
            {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Eye className="mr-2 h-4 w-4" />}
            Add watch-only address
          </Button>

          <div className="rounded-md border border-border bg-muted/20 p-3 text-xs text-muted-foreground">
            Watch-only balances are informational — this wallet holds no key for them and can never spend them.
          </div>

          <div className="flex items-center justify-between">
            <div className="text-sm font-medium">Watching ({watched.length})</div>
            <Button size="sm" variant="ghost" disabled={loadingBalances} onClick={() => void refresh()}>
              {loadingBalances ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            </Button>
          </div>

          <div className="max-h-[38vh] space-y-2 overflow-y-auto">
            {watched.length === 0 && (
              <p className="text-xs text-muted-foreground">Nothing on the watch list yet.</p>
            )}
            {watched.map((w) => (
              <div key={w.address} className="rounded-md border border-border p-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-sm font-medium">{w.label}</span>
                      {w.assetId && <Badge variant="outline" className="font-mono text-[10px]">{w.assetId}</Badge>}
                    </div>
                    <a
                      href={TXC_EXPLORER_ADDR(w.address)}
                      target="_blank"
                      rel="noreferrer"
                      className="block truncate font-mono text-[11px] text-muted-foreground hover:underline"
                    >
                      {w.address}
                    </a>
                    {w.source && <div className="text-[10px] text-muted-foreground">{w.source}</div>}
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <span className="font-mono text-xs">
                      {balances[w.address] === undefined
                        ? "…"
                        : balances[w.address] === null
                          ? "—"
                          : formatTxc(balances[w.address] as number)}
                    </span>
                    <Button
                      size="icon"
                      variant="ghost"
                      className="h-7 w-7"
                      title="Stop watching"
                      onClick={() => {
                        removeWatchAddress(w.address);
                        toast.success("Removed from watch list");
                      }}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
