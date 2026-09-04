// Token picker used in the Send and Receive sheets. Lists TXC native first,
// then any tokens with non-zero balance for the account that pass the
// curated filter (curated = allowlisted or owned). "All" mode shows
// every non-zero balance regardless. Picking a token returns either
// `{ kind: "txc" }` or `{ kind: "token", propertyId, property, divisible }`.
import { useEffect, useMemo, useState } from "react";
import { Check, ChevronDown, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { omniGetAllBalances, type OmniProperty } from "@/lib/omni.functions";
import {
  loadVisibility,
  getProperty,
  tokenLabel,
  formatTokenAmount,
  omniBalanceToRaw,
  omniBalanceToRawUnits,
  type DisplayBalance,
} from "@/lib/txc/tokens";


export type TokenSelection =
  | { kind: "txc" }
  | { kind: "token"; propertyId: number; property: OmniProperty | null; divisible: boolean };

interface Props {
  address: string;
  value: TokenSelection;
  onChange: (sel: TokenSelection) => void;
  /** "label" hides the balances and shows just names — used in Receive. */
  variant?: "full" | "label";
  className?: string;
  /** Optional extra rows (e.g. issuer-owned but zero balance). */
  alwaysInclude?: number[];
}

export function TokenPicker({
  address,
  value,
  onChange,
  variant = "full",
  className,
  alwaysInclude,
}: Props) {
  const [rows, setRows] = useState<DisplayBalance[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(false);
  const vis = useMemo(() => loadVisibility(), []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const res = await omniGetAllBalances({ data: { address } });
        if (cancelled) return;
        const raw = (res.data ?? []).filter(
          (r) => omniBalanceToRawUnits(r.balance) > 0n,
        );
        const ids = new Set<number>(raw.map((r) => r.propertyid));
        for (const id of alwaysInclude ?? []) ids.add(id);
        const withMeta = await Promise.all(
          Array.from(ids).map(async (id): Promise<DisplayBalance> => {
            const row = raw.find((r) => r.propertyid === id);
            return {
              propertyId: id,
              raw: omniBalanceToRaw(row?.balance ?? "0"),
              reserved: omniBalanceToRaw(row?.reserved ?? "0"),
              property: await getProperty(id),
            };

          }),
        );
        if (cancelled) return;
        withMeta.sort((a, b) =>
          tokenLabel(a.property, a.propertyId).localeCompare(
            tokenLabel(b.property, b.propertyId),
          ),
        );
        setRows(withMeta);
      } catch {
        if (!cancelled) setRows([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [address, alwaysInclude]);

  const visibleTokens = (rows ?? []).filter(
    (r) =>
      vis.allowlist.includes(r.propertyId) ||
      r.property?.issuer === address ||
      omniBalanceToRawUnits(r.raw) > 0n,
  );

  // Always include the currently-selected token even if it doesn't pass curation.
  if (value.kind === "token" && !visibleTokens.some((r) => r.propertyId === value.propertyId)) {
    const fallback = (rows ?? []).find((r) => r.propertyId === value.propertyId);
    if (fallback) visibleTokens.push(fallback);
  }

  const currentLabel =
    value.kind === "txc"
      ? "TXC"
      : `${tokenLabel(value.property, value.propertyId)} · #${value.propertyId}`;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className={`justify-between gap-2 font-normal ${className ?? ""}`}
        >
          <span className="truncate">{currentLabel}</span>
          <ChevronDown className="h-3 w-3 shrink-0 opacity-60" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-1">
        <button
          type="button"
          className="flex w-full items-center justify-between rounded-sm px-2 py-1.5 text-sm hover:bg-muted"
          onClick={() => { onChange({ kind: "txc" }); setOpen(false); }}
        >
          <span className="font-medium">TXC</span>
          <span className="flex items-center gap-2 text-xs text-muted-foreground">
            native
            {value.kind === "txc" && <Check className="h-3 w-3" />}
          </span>
        </button>
        <div className="my-1 h-px bg-border" />
        {loading && (
          <div className="flex items-center gap-2 px-2 py-2 text-xs text-muted-foreground">
            <Loader2 className="h-3 w-3 animate-spin" /> Loading tokens…
          </div>
        )}
        {!loading && visibleTokens.length === 0 && (
          <div className="px-2 py-2 text-xs text-muted-foreground">
            No tokens for this account.
          </div>
        )}
        {visibleTokens.map((r) => {
          const selected = value.kind === "token" && value.propertyId === r.propertyId;
          return (
            <button
              key={r.propertyId}
              type="button"
              className="flex w-full items-center justify-between gap-2 rounded-sm px-2 py-1.5 text-sm hover:bg-muted"
              onClick={() => {
                onChange({
                  kind: "token",
                  propertyId: r.propertyId,
                  property: r.property,
                  divisible: r.property?.divisible ?? true,
                });
                setOpen(false);
              }}
            >
              <span className="min-w-0 flex-1 truncate text-left">
                <span className="font-medium">{tokenLabel(r.property, r.propertyId)}</span>
                <span className="ml-1 text-[10px] text-muted-foreground">#{r.propertyId}</span>
              </span>
              <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
                {variant === "full" && (
                  <span className="font-mono tabular-nums">
                    {formatTokenAmount(r.raw, r.property)}
                  </span>
                )}
                {selected && <Check className="h-3 w-3" />}
              </span>
            </button>
          );
        })}
      </PopoverContent>
    </Popover>
  );
}
