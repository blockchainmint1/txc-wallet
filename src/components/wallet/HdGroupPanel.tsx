// Aggregated view across every address that belongs to the same seed.
//
// Used when the user has the "Show individual HD addresses" toggle OFF
// (the default). Renders a combined balance, a merged + deduped tx history,
// a rotating receive address (only advances after the current one receives
// funds), a pooled-UTXO send tab that spends across every address in the
// group in a single tx, an aggregated token list (collapsed per propertyId),
// and a list of the seed's addresses so the user can drill into any one
// to use the existing per-address sign / per-address token flows.

import { useCallback, useEffect, useMemo, useState } from "react";
import QRCode from "qrcode";
import { Scanner } from "@/components/wallet/Scanner";
import {
  ArrowDownLeft,
  ArrowUpRight,
  Copy,
  ExternalLink,
  Loader2,
  Plus,
  RefreshCw,
  ScanLine,
  Send,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { markChangeUsed, pickChangeAccount } from "@/lib/txc/change";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { parseSendCommand, type RecipientRow } from "@/lib/txc/send-command";

import {
  esplora,
  addressBalanceSats,
  partitionMatureUtxos,
  type AddressInfo,
  type Tx,
  type Utxo,
} from "@/lib/txc/esplora";
import { formatTxc, satsToTxc, txcToSats } from "@/lib/txc/units";
import { fetchTxcPrice, fetchTokenUsdPrice, formatUsd, satsToUsd, tokenUsdValue } from "@/lib/txc/price";
import {
  TXC_DEFAULT_FEE_RATE,
  TXC_DUST_SATS,
  TXC_EXPLORER_ADDR,
  TXC_EXPLORER_TX,
} from "@/lib/txc/network";
import {
  buildAndSignPooled,
  normalizeTxcAddress,
  validateTxcAddress,
  estimateInputVBytes,
  type AccountKey,
  type AddressType,
} from "@/lib/txc/wallet";
import { devError } from "@/lib/txc/log";
import { omniGetAllBalances } from "@/lib/omni.functions";
import type { OmniProperty } from "@/lib/omni.functions";
import {
  getProperty,
  formatTokenAmount,
  omniBalanceToRawUnits,
  tokenLabel as omniTokenLabel,
} from "@/lib/txc/tokens";
import { sendToken } from "@/lib/txc/token-send";
import { isOmniCompatibleAddress, OMNI_SEGWIT_ERROR, toOmniUnits } from "@/lib/txc/omni";
import { TokenDetailSheet } from "./tokens/TokenDetailSheet";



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

interface AggregatedToken {
  propertyId: number;
  property: OmniProperty | null;
  totalRaw: bigint;
  // Which member addresses hold this token, with their raw balance.
  holders: { address: string; raw: string }[];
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
      const seen = new Set<string>();
      const merged: Tx[] = [];
      for (const r of results) {
        for (const tx of r.history) {
          if (seen.has(tx.txid)) continue;
          seen.add(tx.txid);
          merged.push(tx);
        }
      }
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

  const receiveAddress = useMemo(() => {
    const byType = new Map<AddressType, AddrSnapshot[]>();
    for (const s of snapshots) {
      if (s.account.index < 0) continue;
      // Never hand out a change-branch or another wallet's path as "receive".
      if (s.account.branch === 1 || s.account.foreign) continue;
      const list = byType.get(s.account.type) ?? [];
      list.push(s);
      byType.set(s.account.type, list);
    }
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
                  {totals.unconfirmed > 0 ? "+" : ""}{formatTxc(totals.unconfirmed)} pending
                </div>
              )}
              {usdRate != null && (
                <div className="mt-1 text-xs text-muted-foreground">
                  ≈ {formatUsd(satsToUsd(totals.confirmed, usdRate) ?? 0)}
                </div>
              )}
            </div>
            <Button size="sm" variant="ghost" onClick={refresh} disabled={loading} title="Refresh">
              {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
            </Button>
          </div>
        </CardHeader>
      </Card>

      <HdTokens group={group} />

      <Tabs defaultValue="receive">
        <TabsList className="grid w-full grid-cols-4">
          <TabsTrigger value="receive"><ArrowDownLeft className="mr-1 h-3.5 w-3.5" /> Receive</TabsTrigger>
          <TabsTrigger value="send"><Send className="mr-1 h-3.5 w-3.5" /> Send</TabsTrigger>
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
                This address rotates automatically once it receives a payment.
              </p>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="send" className="mt-3">
          <HdSendPanel
            group={group}
            pooledBalance={totals.confirmed}
            onSent={refresh}
            ownLabelByAddress={ownLabelByAddress}
          />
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
                Click an address to open it individually (sign messages, send tokens, view per-address details).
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

/* ─────────────────────────── Pooled-UTXO send ─────────────────────────── */

interface MatureUtxoBag {
  byAddress: Map<string, Utxo[]>; // mature, confirmed
  totalMature: number;
  immatureCount: number;
  immatureSats: number;
  minMatureBlocks: number;
}

async function loadMaturePool(group: HdGroup): Promise<MatureUtxoBag> {
  const tip = await esplora.tipHeight();
  const perAddr = await Promise.all(
    group.addresses.map(async (acct) => {
      try {
        const utxos = await esplora.addressUtxosResolved(acct.address);
        const confirmed = utxos.filter((u) => u.status.confirmed);
        const { mature, immature } = await partitionMatureUtxos(confirmed, tip);
        return { address: acct.address, mature, immature };
      } catch (e) {
        devError(`HdSend: utxo fetch ${acct.address}`, e);
        return { address: acct.address, mature: [] as Utxo[], immature: [] as { utxo: Utxo; blocksLeft: number }[] };
      }
    }),
  );
  const byAddress = new Map<string, Utxo[]>();
  let totalMature = 0;
  let immatureCount = 0;
  let immatureSats = 0;
  let minMatureBlocks = Infinity;
  for (const p of perAddr) {
    if (p.mature.length > 0) byAddress.set(p.address, p.mature);
    totalMature += p.mature.reduce((s, u) => s + u.value, 0);
    immatureCount += p.immature.length;
    immatureSats += p.immature.reduce((s, x) => s + x.utxo.value, 0);
    for (const x of p.immature) if (x.blocksLeft < minMatureBlocks) minMatureBlocks = x.blocksLeft;
  }
  return { byAddress, totalMature, immatureCount, immatureSats, minMatureBlocks };
}

function HdSendPanel({
  group,
  pooledBalance,
  onSent,
  ownLabelByAddress,
}: {
  group: HdGroup;
  pooledBalance: number;
  onSent: () => void;
  ownLabelByAddress: Map<string, string>;
}) {
  const [mode, setMode] = useState<"wizard" | "command">("wizard");
  const [recipients, setRecipients] = useState<RecipientRow[]>([{ address: "", amount: "" }]);
  const [command, setCommand] = useState("");
  const [feeRate, setFeeRate] = useState(TXC_DEFAULT_FEE_RATE);
  const [busy, setBusy] = useState(false);
  const [scanningIdx, setScanningIdx] = useState<number | null>(null);
  const [pool, setPool] = useState<MatureUtxoBag | null>(null);
  // Pooled Omni tokens held anywhere in this HD wallet, so a token can be sent
  // straight from here instead of drilling into the holding address.
  const [tokens, setTokens] = useState<AggregatedToken[]>([]);
  const [tokenId, setTokenId] = useState<number | null>(null);
  const selectedToken = tokens.find((t) => t.propertyId === tokenId) ?? null;

  const reloadTokens = useCallback(async () => {
    try {
      const perAddr = await Promise.all(
        group.addresses.map(async (acct) => {
          try {
            const res = await omniGetAllBalances({ data: { address: acct.address } });
            return { address: acct.address, balances: res.data ?? [] };
          } catch {
            return { address: acct.address, balances: [] };
          }
        }),
      );
      const agg = new Map<number, AggregatedToken>();
      for (const p of perAddr) {
        for (const b of p.balances) {
          const raw = omniBalanceToRawUnits(b.balance);
          if (raw <= 0n) continue;
          const cur = agg.get(b.propertyid);
          if (cur) {
            cur.totalRaw += raw;
            cur.holders.push({ address: p.address, raw: raw.toString() });
          } else {
            agg.set(b.propertyid, {
              propertyId: b.propertyid,
              property: null,
              totalRaw: raw,
              holders: [{ address: p.address, raw: raw.toString() }],
            });
          }
        }
      }
      const list = Array.from(agg.values());
      await Promise.all(list.map(async (r) => {
        r.property = await getProperty(r.propertyId).catch(() => null);
      }));
      setTokens(list);
    } catch (e) {
      devError(e);
    }
  }, [group.addresses]);

  useEffect(() => { reloadTokens(); }, [reloadTokens]);

  useEffect(() => {
    esplora.feeRates().then((r) => {
      setFeeRate(Math.max(r.halfHourFee ?? TXC_DEFAULT_FEE_RATE, 2));
    }).catch(() => {});
  }, []);

  const reloadPool = useCallback(async () => {
    try { setPool(await loadMaturePool(group)); } catch (e) { devError(e); }
  }, [group]);

  useEffect(() => { reloadPool(); }, [reloadPool]);

  const updateRecipient = (i: number, patch: Partial<RecipientRow>) => {
    setRecipients((rs) => rs.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  };
  const addRecipient = () => setRecipients((rs) => [...rs, { address: "", amount: "" }]);
  const removeRecipient = (i: number) => setRecipients((rs) => rs.filter((_, idx) => idx !== i));

  const setMaxFor = (i: number) => {
    if (!pool) return;
    const typeByAddress = new Map(group.addresses.map((a) => [a.address, a.type]));
    // Subtract other recipients' amounts so "Max" on row i uses the leftover.
    const otherSats = recipients.reduce((s, r, idx) => {
      if (idx === i || !r.amount.trim()) return s;
      try { return s + txcToSats(r.amount); } catch { return s; }
    }, 0);
    // Fee estimate must match the real signer: per-input vbytes by account type
    // (legacy ≈148, segwit ≈68) plus a small safety buffer for rounding.
    const inputVB = Array.from(pool.byAddress.entries()).reduce((sum, [addr, list]) => {
      const type = typeByAddress.get(addr) ?? "legacy";
      return sum + estimateInputVBytes(type) * list.length;
    }, 0);
    const estVB = 11 + inputVB + 34 * (recipients.length + 1);
    const estFee = Math.ceil(Math.max(estVB * feeRate, 250)) + 50;
    const max = Math.max(0, pool.totalMature - otherSats - estFee);
    updateRecipient(i, { amount: satsToTxc(max) });
  };

  const sendTokenFromPool = async () => {
    const tok = selectedToken;
    if (!tok) return;
    const label = omniTokenLabel(tok.property, tok.propertyId);
    const divisible = tok.property?.divisible ?? true;
    const r = recipients[0];
    if (!r?.address.trim() || !r?.amount.trim()) {
      throw new Error("Recipient address and amount are required");
    }
    const to = normalizeTxcAddress(r.address);
    const ok = await validateTxcAddress(to);
    if (!ok) throw new Error(`Invalid address: ${r.address}`);
    if (!isOmniCompatibleAddress(to)) throw new Error(OMNI_SEGWIT_ERROR);

    const units = toOmniUnits(r.amount.trim(), divisible ? 8 : 0);
    if (units <= 0n) throw new Error("Amount must be greater than zero");
    if (units > tok.totalRaw) {
      throw new Error(`Not enough ${label} in this wallet (have ${formatTokenAmount(tok.totalRaw.toString(), tok.property)})`);
    }

    // Omni balances can't be pooled across inputs: one Class-C transaction
    // moves tokens only from the address that signs it. Use the single holder
    // that covers the full amount.
    const accountByAddr = new Map(group.addresses.map((a) => [a.address, a]));
    const holder = [...tok.holders]
      .sort((a, b) => (BigInt(b.raw) > BigInt(a.raw) ? 1 : -1))
      .find((h) => BigInt(h.raw) >= units && accountByAddr.has(h.address));
    if (!holder) {
      throw new Error(
        `${label} is split across ${tok.holders.length} addresses and no single address holds ${r.amount}. Omni sends can't combine addresses — send smaller amounts, or consolidate the token first.`,
      );
    }
    const account = accountByAddr.get(holder.address);
    if (!account) throw new Error("Couldn't locate the token-holding address key");

    if (!confirm(
      `Send ${r.amount} ${label} (#${tok.propertyId})\nto ${to}\nfrom ${holder.address}\n\nFee rate: ${feeRate} sat/vB\n\nProceed?`,
    )) return;

    const res = await sendToken({
      account,
      propertyId: tok.propertyId,
      divisible,
      amount: r.amount.trim(),
      to,
      feeRate,
    });
    toast.success(`${label} sent`, {
      description: res.txid,
      action: { label: "View", onClick: () => window.open(TXC_EXPLORER_TX(res.txid), "_blank") },
    });
    setRecipients([{ address: "", amount: "" }]);
    onSent();
    reloadTokens();
  };

  const send = async () => {
    setBusy(true);
    try {
      if (selectedToken) {
        await sendTokenFromPool();
        return;
      }
      // 1) Build outputs from current mode.
      let outputs: { address: string; amountSats: number }[];
      if (mode === "command") {
        outputs = parseSendCommand(command).map((o) => ({
          ...o,
          address: normalizeTxcAddress(o.address),
        }));
      } else {
        outputs = [];
        for (const r of recipients) {
          if (!r.address.trim() || !r.amount.trim()) throw new Error("Fill all recipient rows");
          const addr = normalizeTxcAddress(r.address);
          outputs.push({ address: addr, amountSats: txcToSats(r.amount) });
        }
      }
      if (outputs.length === 0) throw new Error("No recipients");

      // 2) Validate addresses + dust.
      for (const o of outputs) {
        const ok = await validateTxcAddress(o.address);
        if (!ok) throw new Error(`Invalid address: ${o.address}`);
        if (o.amountSats < TXC_DUST_SATS) {
          throw new Error(`Amount below dust for ${o.address} (${satsToTxc(TXC_DUST_SATS)} TXC)`);
        }
      }
      const totalOut = outputs.reduce((s, o) => s + o.amountSats, 0);

      // 3) Pool UTXOs and pick largest-first.
      const bag = await loadMaturePool(group);
      setPool(bag);
      if (bag.totalMature === 0) {
        if (bag.immatureSats > 0) {
          throw new Error(`No spendable UTXOs — ${satsToTxc(bag.immatureSats)} TXC locked in immature coinbase outputs (next matures in ~${bag.minMatureBlocks} block${bag.minMatureBlocks === 1 ? "" : "s"}).`);
        }
        throw new Error("No confirmed UTXOs across this HD wallet.");
      }

      const accountByAddr = new Map(group.addresses.map((a) => [a.address, a]));
      type Tagged = { account: AccountKey; utxo: Utxo };
      const all: Tagged[] = [];
      for (const [addrKey, list] of bag.byAddress) {
        const acct = accountByAddr.get(addrKey);
        if (!acct) continue;
        for (const u of list) all.push({ account: acct, utxo: u });
      }
      all.sort((a, b) => b.utxo.value - a.utxo.value);

      const selected: Tagged[] = [];
      let total = 0;
      let satisfied = false;
      const outCount = outputs.length + 1; // +1 for change
      for (const t of all) {
        selected.push(t);
        total += t.utxo.value;
        const inputVB = selected.reduce((s, x) => s + (x.account.type === "segwit" ? 68 : 148), 0);
        const estFee = (11 + inputVB + 34 * outCount) * feeRate;
        if (total >= totalOut + estFee) { satisfied = true; break; }
      }
      if (!satisfied) {
        const inputVB = selected.reduce((s, x) => s + (x.account.type === "segwit" ? 68 : 148), 0);
        const estFee = (11 + inputVB + 34 * outCount) * feeRate;
        const shortBy = totalOut + estFee - total;
        throw new Error(`Insufficient pooled funds after fees — short by ~${satsToTxc(shortBy)} TXC. Pool: ${satsToTxc(bag.totalMature)} TXC across ${all.length} UTXO(s).`);
      }

      // 4) Group selected UTXOs by their owning account so signing is per-account.
      const inputsByAcct = new Map<string, { account: AccountKey; utxos: { txid: string; vout: number; value: number }[] }>();
      for (const t of selected) {
        const key = t.account.address;
        const entry = inputsByAcct.get(key) ?? { account: t.account, utxos: [] };
        entry.utxos.push({ txid: t.utxo.txid, vout: t.utxo.vout, value: t.utxo.value });
        inputsByAcct.set(key, entry);
      }
      const inputs = Array.from(inputsByAcct.values());

      // A scanned seed group can contain several unrelated derivation bases.
      // Never route pooled-spend change to the group's generic receive address:
      // that address may belong to a foreign path which contributed no inputs.
      // Return it to the account that supplied the largest share of this spend.
      const largestInput = inputs.reduce<{ account: AccountKey; total: number } | null>((largest, entry) => {
        const entryTotal = entry.utxos.reduce((sum, utxo) => sum + utxo.value, 0);
        return !largest || entryTotal > largest.total
          ? { account: entry.account, total: entryTotal }
          : largest;
      }, null)?.account;
      if (!largestInput) throw new Error("Couldn't determine a safe change address");
      // Prefer a fresh, unused change address (/1/i) of the same seed and type;
      // fall back to the largest input's own address.
      const freshChange = largestInput.seedKey
        ? pickChangeAccount(largestInput.seedKey, largestInput.type)
        : null;
      const changeAddress = (freshChange ?? largestInput).address;

      const { hex, feeSats } = await buildAndSignPooled({
        inputs,
        outputs,
        changeAddress,
        changeAccount: freshChange ?? undefined,
        feeRate,
      });

      const addrCount = inputs.length;
      const utxoCount = selected.length;
      const recipientLines = outputs
        .map((o) => {
          const lbl = ownLabelByAddress.get(o.address);
          return `  ${satsToTxc(o.amountSats)} TXC → ${o.address}${lbl ? ` (${lbl})` : ""}`;
        })
        .join("\n");
      if (!confirm(
        `Send ${satsToTxc(totalOut)} TXC to ${outputs.length} recipient${outputs.length > 1 ? "s" : ""}:\n` +
        `${recipientLines}\n\n` +
        `Spending ${utxoCount} UTXO${utxoCount > 1 ? "s" : ""} from ${addrCount} address${addrCount > 1 ? "es" : ""}.\n` +
        `Network fee: ${satsToTxc(feeSats)} TXC (${feeRate} sat/vB)\n` +
        `Change → ${changeAddress}\n\nProceed?`,
      )) {
        return;
      }
      const txid = await esplora.broadcast(hex);
      if (freshChange) markChangeUsed(freshChange);
      toast.success("Broadcasted", {
        description: txid,
        action: { label: "View", onClick: () => window.open(TXC_EXPLORER_TX(txid), "_blank") },
      });
      setRecipients([{ address: "", amount: "" }]);
      setCommand("");
      onSent();
      reloadPool();
    } catch (e) {
      devError(e);
      toast.error(e instanceof Error ? e.message : "Send failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardContent className="space-y-4 pt-6">
        <div className="flex items-center justify-between text-xs">
          <span className="text-muted-foreground">Spendable pool</span>
          <span className="font-medium">
            {pool ? `${satsToTxc(pool.totalMature)} TXC` : `${satsToTxc(pooledBalance)} TXC`}
            {pool && pool.byAddress.size > 0 && (
              <span className="ml-1 text-muted-foreground">
                · {Array.from(pool.byAddress.values()).reduce((s, l) => s + l.length, 0)} UTXO across {pool.byAddress.size} addr
              </span>
            )}
          </span>
        </div>

        {pool && pool.immatureCount > 0 && (
          <div className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-700 dark:text-amber-300">
            {satsToTxc(pool.immatureSats)} TXC locked in {pool.immatureCount} immature coinbase output{pool.immatureCount > 1 ? "s" : ""} (next matures in ~{pool.minMatureBlocks} block{pool.minMatureBlocks === 1 ? "" : "s"}).
          </div>
        )}

        {tokens.length > 0 && (
          <div className="space-y-1">
            <Label className="text-xs">Asset</Label>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => setTokenId(null)}
                className={`rounded-md border px-2.5 py-1 text-xs ${tokenId === null ? "border-foreground bg-muted font-medium" : "border-border text-muted-foreground"}`}
              >
                TXC
              </button>
              {tokens.map((t) => (
                <button
                  key={t.propertyId}
                  type="button"
                  onClick={() => { setTokenId(t.propertyId); setMode("wizard"); setRecipients((rs) => [rs[0] ?? { address: "", amount: "" }]); }}
                  className={`rounded-md border px-2.5 py-1 text-xs ${tokenId === t.propertyId ? "border-foreground bg-muted font-medium" : "border-border text-muted-foreground"}`}
                  title={`#${t.propertyId} · ${formatTokenAmount(t.totalRaw.toString(), t.property)}`}
                >
                  {omniTokenLabel(t.property, t.propertyId)}
                </button>
              ))}
            </div>
            {selectedToken && (
              <p className="text-[11px] text-muted-foreground">
                Balance {formatTokenAmount(selectedToken.totalRaw.toString(), selectedToken.property)}{" "}
                {omniTokenLabel(selectedToken.property, selectedToken.propertyId)} · legacy{" "}
                <span className="font-mono">T…</span> recipients only, one per transaction.
              </p>
            )}
          </div>
        )}

        <div className={`flex rounded-md bg-muted p-1 text-xs ${selectedToken ? "hidden" : ""}`}>
          <button
            type="button"
            className={`flex-1 rounded px-3 py-1 ${mode === "wizard" ? "bg-primary text-primary-foreground" : "text-muted-foreground"}`}
            onClick={() => setMode("wizard")}
          >
            Wizard
          </button>
          <button
            type="button"
            className={`flex-1 rounded px-3 py-1 ${mode === "command" ? "bg-primary text-primary-foreground" : "text-muted-foreground"}`}
            onClick={() => setMode("command")}
          >
            Command
          </button>
        </div>

        {mode === "wizard" && (
          <div className="space-y-4">
            {recipients.map((r, i) => {
              const matchedLabel = r.address.trim() ? ownLabelByAddress.get(r.address.trim()) : undefined;
              return (
                <div key={i} className="space-y-2 rounded-md border border-border p-3">
                  <div className="flex items-center justify-between">
                    <Label className="text-xs">Recipient {recipients.length > 1 ? i + 1 : ""}</Label>
                    <div className="flex items-center gap-2">
                      {matchedLabel && <Badge variant="secondary" className="text-[10px]">{matchedLabel}</Badge>}
                      {recipients.length > 1 && (
                        <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => removeRecipient(i)}>
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      )}
                    </div>
                  </div>
                  <div className="flex gap-2">
                    <Input
                      value={r.address}
                      onChange={(e) => updateRecipient(i, { address: e.target.value })}
                      placeholder={selectedToken ? "T… (legacy only)" : "T… or txc1q…"}
                      className="font-mono text-xs sm:text-sm"
                    />
                    <Button
                      variant="outline"
                      size="icon"
                      onClick={() => setScanningIdx(scanningIdx === i ? null : i)}
                    >
                      <ScanLine className="h-4 w-4" />
                    </Button>
                  </div>
                  {scanningIdx === i && (
                    <div className="overflow-hidden rounded-md border border-border">
                      <Scanner
                        onScan={(results) => {
                          const text = results[0]?.rawValue;
                          if (!text) return;
                          const match = text.match(/^(?:texitcoin|txc):([^?]+)/i);
                          const addr = (match ? match[1] : text).trim();
                          updateRecipient(i, { address: addr });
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
                      placeholder="0.0"
                      inputMode="decimal"
                    />
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() =>
                        selectedToken
                          ? updateRecipient(i, {
                              amount: formatTokenAmount(
                                selectedToken.totalRaw.toString(),
                                selectedToken.property,
                              ),
                            })
                          : setMaxFor(i)
                      }
                      disabled={selectedToken ? false : !pool || pool.totalMature === 0}
                    >
                      Max
                    </Button>
                  </div>
                  {selectedToken && /^txc1/i.test(r.address.trim()) && (
                    <p className="text-[11px] text-destructive">
                      That&apos;s a segwit (txc1…) address — the Omni layer can&apos;t read it, so the
                      token transfer would never be applied. Ask for a T… address.
                    </p>
                  )}
                </div>
              );
            })}
            {!selectedToken && (
              <Button type="button" variant="outline" size="sm" onClick={addRecipient} className="w-full">
                <Plus className="mr-1 h-4 w-4" /> Add recipient
              </Button>
            )}
          </div>
        )}

        {mode === "command" && (
          <div className="space-y-2">
            <Label htmlFor="hd-cmd" className="text-xs">Paste command</Label>
            <Textarea
              id="hd-cmd"
              value={command}
              onChange={(e) => setCommand(e.target.value)}
              placeholder={`Examples:\n  send T... 1.5\n  T...,1.5\n  T... 1.5 T... 0.25\n  { "T...": 1.5, "txc1q...": 0.25 }`}
              rows={6}
              className="font-mono text-xs"
            />
            <p className="text-[11px] text-muted-foreground">
              One per line as <code>address,amount</code> (or space-separated), pairs on one line, or JSON.
              Optional leading <code>send</code> / <code>sendmany</code>. A header row is ignored.
            </p>
          </div>
        )}

        <div>
          <Label htmlFor="hd-fee" className="text-xs">Fee rate (sat/vB)</Label>
          <Input
            id="hd-fee"
            type="number"
            min={1}
            value={feeRate}
            onChange={(e) => setFeeRate(Math.max(1, Number(e.target.value) || 1))}
          />
        </div>

        <Button className="w-full" onClick={send} disabled={busy}>
          {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          <Send className="mr-2 h-4 w-4" />{" "}
          {selectedToken
            ? `Send ${omniTokenLabel(selectedToken.property, selectedToken.propertyId)}`
            : "Send from HD wallet"}
        </Button>
        <p className="text-center text-[11px] text-muted-foreground">
          {selectedToken
            ? "Tokens move from the single address that holds them; the TXC dust + fee come from that address too."
            : "Picks UTXOs largest-first across every address in this wallet. Change returns to the address that contributed the most input."}
        </p>
      </CardContent>
    </Card>
  );
}

/* ─────────────────────────── Aggregated tokens ─────────────────────────── */

function HdTokens({ group }: { group: HdGroup }) {
  const [rows, setRows] = useState<AggregatedToken[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [rpcError, setRpcError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const [selected, setSelected] = useState<{
    account: AccountKey;
    propertyId: number;
    property: OmniProperty | null;
    balanceRaw: string;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const perAddr = await Promise.all(
          group.addresses.map(async (acct) => {
            try {
              const res = await omniGetAllBalances({ data: { address: acct.address } });
              if (res.error) return { address: acct.address, balances: [] as { propertyid: number; balance: string; reserved: string }[], error: res.error };
              return { address: acct.address, balances: res.data ?? [], error: null as string | null };
            } catch (e) {
              return {
                address: acct.address,
                balances: [] as { propertyid: number; balance: string; reserved: string }[],
                error: e instanceof Error ? e.message : String(e),
              };
            }
          }),
        );
        if (cancelled) return;
        const errors = perAddr.map((p) => p.error).filter(Boolean) as string[];
        setRpcError(errors.length > 0 && errors.length >= perAddr.length ? errors[0] : null);
        const agg = new Map<number, AggregatedToken>();
        for (const p of perAddr) {
          for (const b of p.balances) {
            // RPC returns divisible balances as decimal strings — normalize.
            const raw = omniBalanceToRawUnits(b.balance);
            if (raw <= 0n) continue;
            const rawStr = raw.toString();
            const cur = agg.get(b.propertyid);
            if (cur) {
              cur.totalRaw += raw;
              cur.holders.push({ address: p.address, raw: rawStr });
            } else {
              agg.set(b.propertyid, {
                propertyId: b.propertyid,
                property: null,
                totalRaw: raw,
                holders: [{ address: p.address, raw: rawStr }],
              });
            }
          }
        }
        // Resolve metadata in parallel.
        const list = Array.from(agg.values());
        await Promise.all(list.map(async (r) => {
          r.property = await getProperty(r.propertyId).catch(() => null);
        }));
        list.sort((a, b) => omniTokenLabel(a.property, a.propertyId).localeCompare(
          omniTokenLabel(b.property, b.propertyId),
        ));
        if (!cancelled) setRows(list);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [group.addresses, nonce]);

  const openToken = (r: AggregatedToken) => {
    // Omni sends sign from a single address — open the panel against
    // whichever member address holds the most of this token.
    const biggest = [...r.holders].sort((a, b) => {
      const av = omniBalanceToRawUnits(a.raw);
      const bv = omniBalanceToRawUnits(b.raw);
      return av === bv ? 0 : av > bv ? -1 : 1;
    })[0];
    if (!biggest) return;
    const account = group.addresses.find((a) => a.address === biggest.address);
    if (!account) return;
    setSelected({
      account,
      propertyId: r.propertyId,
      property: r.property,
      balanceRaw: biggest.raw,
    });
  };

  if (loading && !rows) {
    return (
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">Tokens</CardTitle>
        </CardHeader>
        <CardContent className="pt-0">
          <div className="flex items-center gap-2 px-1 py-2 text-xs text-muted-foreground">
            <Loader2 className="h-3 w-3 animate-spin" /> Loading tokens…
          </div>
        </CardContent>
      </Card>
    );
  }

  return (
    <>
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-sm">
            Tokens{" "}
            <span className="text-xs font-normal text-muted-foreground">(pooled · {rows?.length ?? 0})</span>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-1 pt-0">
          {(rows ?? []).map((r) => (
            <HdTokenRow key={r.propertyId} row={r} onOpen={() => openToken(r)} />
          ))}
          {rows && rows.length === 0 && (
            <p className="rounded-md border border-dashed border-border px-3 py-2 text-center text-xs text-muted-foreground">
              {rpcError
                ? `Token data unavailable: ${rpcError}`
                : "No tokens on this wallet yet. Tokens you receive (like TSD) will appear here."}
            </p>
          )}
          {rows && rows.length > 0 && (
            <p className="px-1 pt-1 text-[11px] text-muted-foreground">
              Tap a token to open its panel — send, bulk-send, or mint/burn from there.
            </p>
          )}
        </CardContent>
      </Card>
      {selected && (
        <TokenDetailSheet
          open={!!selected}
          onOpenChange={(o) => { if (!o) setSelected(null); }}
          account={selected.account}
          propertyId={selected.propertyId}
          property={selected.property}
          balanceRaw={selected.balanceRaw}
          onAfterAction={() => setNonce((n) => n + 1)}
        />
      )}
    </>
  );
}

function HdTokenRow({ row, onOpen }: { row: AggregatedToken; onOpen: () => void }) {
  const name = omniTokenLabel(row.property, row.propertyId);
  const amount = formatTokenAmount(row.totalRaw.toString(), row.property);
  const [usdPrice, setUsdPrice] = useState<number | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetchTokenUsdPrice(row.propertyId).then((p) => { if (!cancelled) setUsdPrice(p); });
    return () => { cancelled = true; };
  }, [row.propertyId]);
  const usdValue = tokenUsdValue(row.totalRaw.toString(), row.property?.divisible ?? true, usdPrice);
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex w-full items-center justify-between gap-2 rounded-md border border-border px-3 py-2 text-left text-sm transition hover:border-foreground/30"
      title={row.holders.map((h) => `${h.address.slice(0, 10)}… : ${formatTokenAmount(h.raw, row.property)}`).join("\n")}
    >
      <div className="min-w-0">
        <div className="flex items-center gap-1.5">
          <span className="truncate font-medium">{name}</span>
          <span className="shrink-0 text-[10px] text-muted-foreground">#{row.propertyId}</span>
          {row.holders.length > 1 && (
            <Badge variant="outline" className="h-4 px-1 text-[9px]">
              {row.holders.length} addrs
            </Badge>
          )}
        </div>
      </div>
      <div className="shrink-0 text-right">
        <div className="font-mono text-sm tabular-nums">{amount}</div>
        {usdValue != null && (
          <div className="text-[10px] tabular-nums text-muted-foreground">≈ {formatUsd(usdValue)}</div>
        )}
      </div>
    </button>
  );
}
