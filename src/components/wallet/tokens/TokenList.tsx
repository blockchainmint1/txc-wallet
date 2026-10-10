// Inline list of Omni token balances for a single account.
// Renders directly under the TXC balance card. Curated/All filter is
// controlled by the parent. Tap a row to open the token detail sheet
// (Send / Mint / Burn).
import { useEffect, useState } from "react";
import { Loader2, EyeOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { omniGetAllBalances } from "@/lib/omni.functions";
import {
  loadVisibility,
  saveVisibility,
  setHidden,
  isHidden,
  getProperty,
  formatTokenAmount,
  tokenLabel,
  canMintBurn,
  omniBalanceToRaw,
  omniBalanceToRawUnits,
  type TokenVisibility,
  type DisplayBalance,
} from "@/lib/txc/tokens";
import { fetchTokenUsdPrice, tokenUsdValue, formatUsd } from "@/lib/txc/price";

import type { AccountKey } from "@/lib/txc/wallet";
import { TokenDetailSheet } from "./TokenDetailSheet";

type FilterMode = "curated" | "all";

interface Props {
  account: AccountKey;
  filter: FilterMode;
  /** Notify parent the account has at least one token (so it can show a tab/badge). */
  onCountChange?: (visible: number, total: number) => void;
}

export function TokenList({ account, filter, onCountChange }: Props) {
  const address = account.address;
  const [rows, setRows] = useState<DisplayBalance[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [vis, setVis] = useState<TokenVisibility>(() => loadVisibility());
  const [showHidden, setShowHidden] = useState(false);
  const [selected, setSelected] = useState<DisplayBalance | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [rpcError, setRpcError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const refresh = async () => {
      setLoading(true);
      try {
        const res = await omniGetAllBalances({ data: { address } });
        if (cancelled) return;
        setRpcError(res.error ?? null);
        const raw = res.data ?? [];
        const filtered = raw.filter((r) => omniBalanceToRawUnits(r.balance) > 0n);
        const withMeta = await Promise.all(
          filtered.map(async (r): Promise<DisplayBalance> => ({
            propertyId: r.propertyid,
            raw: omniBalanceToRaw(r.balance),
            reserved: omniBalanceToRaw(r.reserved),
            property: await getProperty(r.propertyid),
          })),
        );

        if (cancelled) return;
        withMeta.sort((a, b) => {
          const aOwn = a.property?.issuer === address ? 0 : 1;
          const bOwn = b.property?.issuer === address ? 0 : 1;
          if (aOwn !== bOwn) return aOwn - bOwn;
          return tokenLabel(a.property, a.propertyId).localeCompare(
            tokenLabel(b.property, b.propertyId),
          );
        });
        setRows(withMeta);
      } catch (e) {
        if (!cancelled) {
          setRows([]);
          setRpcError(e instanceof Error ? e.message : "Network error");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    refresh();
    const t = window.setInterval(refresh, 60_000);
    return () => { cancelled = true; window.clearInterval(t); };
  }, [address, refreshNonce]);

  const allRows = rows ?? [];
  // Holding a non-zero balance is curation enough — never hide a token the
  // account actually owns behind the allowlist.
  const passesCurated = (r: DisplayBalance) =>
    vis.allowlist.includes(r.propertyId) ||
    r.property?.issuer === address ||
    omniBalanceToRawUnits(r.raw) > 0n;

  const passesFilter = (r: DisplayBalance) =>
    filter === "all" ? true : passesCurated(r);

  const hiddenRows = allRows.filter((r) => isHidden(vis, address, r.propertyId));
  const visibleRows = allRows
    .filter((r) => !isHidden(vis, address, r.propertyId))
    .filter(passesFilter);

  useEffect(() => {
    onCountChange?.(visibleRows.length, allRows.length);
  }, [visibleRows.length, allRows.length, onCountChange]);

  if (loading && !rows) {
    return (
      <div className="flex items-center gap-2 px-3 py-2 text-xs text-muted-foreground">
        <Loader2 className="h-3 w-3 animate-spin" /> Loading tokens…
      </div>
    );
  }

  if (allRows.length === 0) {
    return (
      <p className="rounded-md border border-dashed border-border px-3 py-2 text-center text-xs text-muted-foreground">
        {rpcError
          ? `Token data unavailable: ${rpcError}`
          : "No tokens on this address yet. Tokens you receive will appear here."}
      </p>
    );
  }

  return (
    <div className="space-y-1">
      {visibleRows.map((r) => (
        <TokenRow
          key={r.propertyId}
          row={r}
          address={address}
          onOpen={() => setSelected(r)}
          onHide={() => {
            const next = setHidden(vis, address, r.propertyId, true);
            setVis(next);
            saveVisibility(next);
            toast.success(`${tokenLabel(r.property, r.propertyId)} hidden for this account`);
          }}
        />
      ))}
      {visibleRows.length === 0 && (
        <p className="rounded-md border border-dashed border-border px-3 py-2 text-center text-xs text-muted-foreground">
          {filter === "curated"
            ? "No curated tokens. Switch to All to see everything."
            : "No tokens to show."}
        </p>
      )}
      {hiddenRows.length > 0 && (
        <button
          type="button"
          className="flex w-full items-center justify-center gap-1 rounded-md px-2 py-1 text-[11px] text-muted-foreground transition hover:text-foreground"
          onClick={() => setShowHidden((s) => !s)}
        >
          <EyeOff className="h-3 w-3" />
          {showHidden ? "Hide spam" : `+ ${hiddenRows.length} hidden`}
        </button>
      )}
      {showHidden && hiddenRows.map((r) => (
        <TokenRow
          key={`h-${r.propertyId}`}
          row={r}
          address={address}
          muted
          onOpen={() => setSelected(r)}
          onHide={() => {
            const next = setHidden(vis, address, r.propertyId, false);
            setVis(next);
            saveVisibility(next);
            toast.success(`${tokenLabel(r.property, r.propertyId)} unhidden`);
          }}
          unhide
        />
      ))}

      {selected && (
        <TokenDetailSheet
          open={!!selected}
          onOpenChange={(o) => { if (!o) setSelected(null); }}
          account={account}
          propertyId={selected.propertyId}
          property={selected.property}
          balanceRaw={selected.raw}
          onAfterAction={() => setRefreshNonce((n) => n + 1)}
        />
      )}
    </div>
  );
}

function TokenRow({
  row,
  address,
  onOpen,
  onHide,
  muted,
  unhide,
}: {
  row: DisplayBalance;
  address: string;
  onOpen: () => void;
  onHide: () => void;
  muted?: boolean;
  unhide?: boolean;
}) {
  const name = tokenLabel(row.property, row.propertyId);
  const amount = formatTokenAmount(row.raw, row.property);
  const owned = row.property?.issuer === address;
  const mintable = canMintBurn(row.property, address);
  const [usdPrice, setUsdPrice] = useState<number | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetchTokenUsdPrice(row.propertyId).then((p) => { if (!cancelled) setUsdPrice(p); });
    return () => { cancelled = true; };
  }, [row.propertyId]);
  const usdValue = tokenUsdValue(row.raw, row.property?.divisible ?? true, usdPrice);
  return (
    <div
      className={`flex items-center justify-between gap-2 rounded-md border border-border px-3 py-2 text-sm transition hover:border-foreground/30 ${
        muted ? "opacity-50" : ""
      }`}
    >
      <button
        type="button"
        onClick={onOpen}
        className="flex min-w-0 flex-1 items-center justify-between gap-2 text-left"
      >
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="truncate font-medium">{name}</span>
            <span className="shrink-0 text-[10px] text-muted-foreground">#{row.propertyId}</span>
            {owned && (
              <Badge variant="outline" className="h-4 border-primary/40 px-1 text-[9px] text-primary">
                owned
              </Badge>
            )}
            {mintable && (
              <Badge variant="outline" className="h-4 border-emerald-500/40 px-1 text-[9px] text-emerald-600 dark:text-emerald-400">
                managed
              </Badge>
            )}
          </div>
          {row.property?.issuer && !owned && (
            <div className="truncate text-[10px] text-muted-foreground">
              by {row.property.issuer.slice(0, 8)}…
            </div>
          )}
        </div>
        <div className="shrink-0 text-right">
          <div className="font-mono text-sm tabular-nums">{amount}</div>
          {usdValue != null && (
            <div className="text-[10px] tabular-nums text-muted-foreground">
              ≈ {formatUsd(usdValue)}
            </div>
          )}
        </div>
      </button>
      <Button
        size="sm"
        variant="ghost"
        className="h-7 w-7 shrink-0 p-0"
        title={unhide ? "Unhide" : "Hide for this account"}
        onClick={(e) => { e.stopPropagation(); onHide(); }}
      >
        <EyeOff className="h-3 w-3" />
      </Button>
    </div>
  );
}
