// Aggregated view across every address that belongs to the same seed.
//
// Used when the user has the "Show individual HD addresses" toggle OFF
// (the default). Renders a combined balance, a merged + deduped tx history,
// a rotating receive address (only advances after the current one receives
// funds), and a list of the seed's addresses so the user can drill into any
// one to use the existing per-address send / sign / token flows.

import { useCallback, useEffect, useMemo, useState } from "react";
import QRCode from "qrcode";
import {
  ArrowDownLeft,
  ArrowUpRight,
  Copy,
  ExternalLink,
  Loader2,
  RefreshCw,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";

import { esplora, addressBalanceSats, type AddressInfo, type Tx } from "@/lib/txc/esplora";
import { formatTxc } from "@/lib/txc/units";
import { fetchTxcPrice, formatUsd, satsToUsd } from "@/lib/txc/price";
import { TXC_EXPLORER_ADDR, TXC_EXPLORER_TX } from "@/lib/txc/network";
import type { AccountKey, AddressType } from "@/lib/txc/wallet";
import { devError } from "@/lib/txc/log";

export interface HdGroup {
  seedKey: string;
  label: string;
  addresses: AccountKey[];
}

interface AddrSnapshot {
  account: AccountKey;
  info: AddressInfo | null;
  balanceSats: number;
  unconfirmedSats: number;
  txCount: number;
}

export function HdGroupPanel({
  group,
  ownLabelByAddress,
  onSelectAddress,
}: {
  group: HdGroup;
  ownLabelByAddress: Map<string, string>;
  /** Drill into a single address — opens the existing AccountPanel for that one. */
  onSelectAddress: (address: string) => void;
}) {
  const [snapshots, setSnapshots] = useState<AddrSnapshot[]>([]);
  const [txs, setTxs] = useState<Tx[]>([]);
  const [loading, setLoading] = useState(false);
  const [usdRate, setUsdRate] = useState<number | null>(null);
  const [qrUrl, setQrUrl] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      // Parallel address info + tx fetch for every member address.
      const results = await Promise.all(
        group.addresses.map(async (acct) => {
          try {
            const [info, history] = await Promise.all([
              esplora.addressInfo(acct.address),
              esplora.addressTxs(acct.address),
            ]);
            const { confirmed, unconfirmed } = addressBalanceSats(info);
            return {
              snapshot: {
                account: acct,
                info,
                balanceSats: confirmed,
                unconfirmedSats: unconfirmed,
                txCount: info.chain_stats.tx_count + info.mempool_stats.tx_count,
              } as AddrSnapshot,
              history,
            };
          } catch (e) {
            devError(`HdGroupPanel: failed to fetch ${acct.address}`, e);
            return {
              snapshot: {
                account: acct,
                info: null,
                balanceSats: 0,
                unconfirmedSats: 0,
                txCount: 0,
              } as AddrSnapshot,
              history: [] as Tx[],
            };
          }
        }),
      );
      setSnapshots(results.map((r) => r.snapshot));
      // Merge + dedupe txs by txid (a tx can touch multiple of our addresses).
      const seen = new Set<string>();
      const merged: Tx[] = [];
      for (const r of results) {
        for (const tx of r.history) {
          if (seen.has(tx.txid)) continue;
          seen.add(tx.txid);
          merged.push(tx);
        }
      }
      // Newest first. Mempool (no block_time) at the top.
      merged.sort((a, b) => (b.status.block_time ?? 1e15) - (a.status.block_time ?? 1e15));
      setTxs(merged);
    } catch (e) {
      devError(e);
      toast.error("Failed to load HD wallet data");
    } finally {
      setLoading(false);
    }
  }, [group.addresses]);

  useEffect(() => {
    refresh();
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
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

  useEffect(() => {
    let cancelled = false;
    fetchTxcPrice().then((p) => { if (!cancelled) setUsdRate(p?.USD ?? null); }).catch(() => {});
    return () => { cancelled = true; };
  }, []);

  const totals = useMemo(() => {
    const confirmed = snapshots.reduce((n, s) => n + s.balanceSats, 0);
    const unconfirmed = snapshots.reduce((n, s) => n + s.unconfirmedSats, 0);
    return { confirmed, unconfirmed, total: confirmed + unconfirmed };
  }, [snapshots]);

  /**
   * Receive address = lowest-index external (BIP44 /0/*) address with NO
   * on-chain activity (chain_stats.tx_count + mempool === 0). When the
   * current receive address gets funded, the next render advances to the
   * next unused one automatically — matching the "rotate only after funded"
   * behavior the user picked.
   *
   * Falls back to: highest-index external address (so we always show one).
   */
  const receiveAddress = useMemo(() => {
    // "External" addresses in the v1 HD model are the only ones in the
    // accounts list (the internal /1 branch isn't promoted into accounts yet).
    // Group them by type so we can show one per script type if the user mixes.
    const byType = new Map<AddressType, AddrSnapshot[]>();
    for (const s of snapshots) {
      if (s.account.index < 0) continue; // skip WIFs (shouldn't be in HD groups anyway)
      const list = byType.get(s.account.type) ?? [];
      list.push(s);
      byType.set(s.account.type, list);
    }
    // Prefer the user's first-used type (sorted by index ascending).
    const preferType: AddressType = byType.get("segwit")?.length ? "segwit" : "legacy";
    const candidates = (byType.get(preferType) ?? []).sort((a, b) => a.account.index - b.account.index);
    const unused = candidates.find((s) => s.txCount === 0);
    return (unused ?? candidates[candidates.length - 1])?.account;
  }, [snapshots]);

  useEffect(() => {
    if (!receiveAddress) { setQrUrl(null); return; }
    QRCode.toDataURL(receiveAddress.address, { width: 260, margin: 1 })
      .then(setQrUrl)
      .catch(() => setQrUrl(null));
  }, [receiveAddress?.address]);

  const sortedSnapshots = useMemo(
    () => [...snapshots].sort((a, b) => (b.balanceSats + b.unconfirmedSats) - (a.balanceSats + a.unconfirmedSats)),
    [snapshots],
  );

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-start justify-between gap-2">
            <div>
              <CardDescription>HD Wallet · {group.addresses.length} address{group.addresses.length === 1 ? "" : "es"}</CardDescription>
              <CardTitle className="text-3xl font-semibold tabular-nums">
                {formatTxc(totals.confirmed)} <span className="text-base text-muted-foreground">TXC</span>
              </CardTitle>
              {totals.unconfirmed !== 0 && (
                <div className="mt-1 text-xs text-amber-500">
                  {totals.unconfirmed > 0 ? "+" : ""}{formatTxc(totals.unconfirmed)} TXC pending
                </div>
              )}
              {usdRate != null && (
                <div className="mt-1 text-xs text-muted-foreground">
                  ≈ {formatUsd(satsToUsd(totals.confirmed, usdRate))}
                </div>
              )}
            </div>
            <Button size="sm" variant="ghost" onClick={refresh} disabled={loading} title="Refresh">
              {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
            </Button>
          </div>
        </CardHeader>
      </Card>

      <Tabs defaultValue="receive">
        <TabsList className="grid w-full grid-cols-3">
          <TabsTrigger value="receive"><ArrowDownLeft className="mr-1 h-3.5 w-3.5" /> Receive</TabsTrigger>
          <TabsTrigger value="addresses">Addresses</TabsTrigger>
          <TabsTrigger value="history">History</TabsTrigger>
        </TabsList>

        <TabsContent value="receive" className="mt-3">
          <Card>
            <CardContent className="flex flex-col items-center gap-3 pt-6">
              {qrUrl
                ? <img src={qrUrl} alt="receive address QR" className="h-44 w-44 rounded-md bg-white p-2" />
                : <div className="flex h-44 w-44 items-center justify-center text-muted-foreground"><Loader2 className="h-5 w-5 animate-spin" /></div>}
              <div className="text-center">
                <div className="break-all font-mono text-xs">{receiveAddress?.address ?? "—"}</div>
                <div className="mt-1 text-[11px] text-muted-foreground">
                  {receiveAddress?.type === "segwit" ? "Native SegWit (txc1q…)" : "Legacy (T…)"} ·
                  index {receiveAddress?.index} ·
                  {receiveAddress && snapshots.find((s) => s.account.address === receiveAddress.address)?.txCount === 0
                    ? " never used"
                    : " already used (rotate by deriving more)"}
                </div>
              </div>
              <div className="flex gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={async () => {
                    if (!receiveAddress) return;
                    await navigator.clipboard.writeText(receiveAddress.address);
                    toast.success("Address copied");
                  }}
                  disabled={!receiveAddress}
                >
                  <Copy className="mr-1 h-3.5 w-3.5" /> Copy
                </Button>
                {receiveAddress && (
                  <Button size="sm" variant="ghost" asChild>
                    <a href={TXC_EXPLORER_ADDR(receiveAddress.address)} target="_blank" rel="noreferrer">
                      <ExternalLink className="mr-1 h-3.5 w-3.5" /> Explorer
                    </a>
                  </Button>
                )}
              </div>
              <p className="max-w-sm text-center text-[11px] text-muted-foreground">
                This address rotates automatically once it receives a payment. To send funds, open the Addresses tab and pick one with a balance.
              </p>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="addresses" className="mt-3">
          <Card>
            <CardContent className="space-y-1 pt-4">
              {sortedSnapshots.map((s) => (
                <button
                  key={s.account.address}
                  type="button"
                  onClick={() => onSelectAddress(s.account.address)}
                  className="flex w-full items-center justify-between gap-2 rounded-md border border-border px-3 py-2 text-left transition hover:border-foreground/40 hover:bg-muted/30"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-xs">
                      <span className="font-medium truncate">{s.account.label}</span>
                      <Badge
                        variant="outline"
                        className={s.account.type === "segwit"
                          ? "border-emerald-500/40 text-emerald-600 dark:text-emerald-400"
                          : "border-amber-500/40 text-amber-700 dark:text-amber-400"}
                      >
                        {s.account.type === "segwit" ? "SegWit" : "Legacy"}
                      </Badge>
                      {s.txCount === 0 && <Badge variant="secondary" className="text-[10px]">unused</Badge>}
                    </div>
                    <div className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">{s.account.address}</div>
                  </div>
                  <div className="shrink-0 text-right">
                    <div className="font-mono text-sm tabular-nums">{formatTxc(s.balanceSats)}</div>
                    {s.unconfirmedSats !== 0 && (
                      <div className="text-[11px] text-amber-500 tabular-nums">
                        {s.unconfirmedSats > 0 ? "+" : ""}{formatTxc(s.unconfirmedSats)} pending
                      </div>
                    )}
                  </div>
                </button>
              ))}
              {sortedSnapshots.length === 0 && (
                <p className="px-2 py-3 text-center text-xs text-muted-foreground">No addresses</p>
              )}
              <p className="px-2 pt-2 text-[11px] text-muted-foreground">
                Pooled-UTXO sending across all of these in one click is coming next. For now, click an address to send/sign from it.
              </p>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="history" className="mt-3">
          <Card>
            <CardContent className="space-y-1 pt-4">
              {txs.length === 0 && !loading && (
                <p className="px-2 py-3 text-center text-xs text-muted-foreground">No transactions yet</p>
              )}
              {txs.map((tx) => {
                const ownAddrs = new Set(group.addresses.map((a) => a.address));
                let delta = 0;
                for (const v of tx.vout) {
                  if (v.scriptpubkey_address && ownAddrs.has(v.scriptpubkey_address)) delta += v.value;
                }
                for (const i of tx.vin) {
                  if (i.prevout?.scriptpubkey_address && ownAddrs.has(i.prevout.scriptpubkey_address)) delta -= i.prevout.value;
                }
                const incoming = delta >= 0;
                const counterparty =
                  incoming
                    ? tx.vin.find((i) => i.prevout?.scriptpubkey_address && !ownAddrs.has(i.prevout.scriptpubkey_address))?.prevout?.scriptpubkey_address
                    : tx.vout.find((v) => v.scriptpubkey_address && !ownAddrs.has(v.scriptpubkey_address))?.scriptpubkey_address;
                const cpLabel = counterparty ? (ownLabelByAddress.get(counterparty) ?? counterparty) : "—";
                return (
                  <a
                    key={tx.txid}
                    href={TXC_EXPLORER_TX(tx.txid)}
                    target="_blank"
                    rel="noreferrer"
                    className="flex items-center justify-between gap-3 rounded-md border border-border px-3 py-2 text-xs transition hover:border-foreground/40 hover:bg-muted/30"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      {incoming
                        ? <ArrowDownLeft className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
                        : <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-amber-500" />}
                      <div className="min-w-0">
                        <div className="truncate font-mono text-[11px]">{cpLabel}</div>
                        <div className="text-[10px] text-muted-foreground">
                          {tx.status.confirmed
                            ? new Date((tx.status.block_time ?? 0) * 1000).toLocaleString()
                            : "Mempool"}
                        </div>
                      </div>
                    </div>
                    <div className={`font-mono tabular-nums ${incoming ? "text-emerald-500" : "text-amber-500"}`}>
                      {incoming ? "+" : ""}{formatTxc(delta)}
                    </div>
                  </a>
                );
              })}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
