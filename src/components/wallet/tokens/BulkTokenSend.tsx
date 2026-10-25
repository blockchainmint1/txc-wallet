// Bulk / payroll sending for a single Omni token.
// Paste a list (JSON, "addr amount" lines, or a flat stream) or build rows by
// hand. After the multi-send activation block, up to 7 recipients share one
// transaction (the payload chains across OP_RETURN outputs); each transaction
// is chained through change so there's no wait between payouts.
import { useEffect, useMemo, useState } from "react";
import { Loader2, Plus, Trash2, Send as SendIcon, CheckCircle2, XCircle, Copy, ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Progress } from "@/components/ui/progress";
import { toast } from "sonner";
import type { AccountKey } from "@/lib/txc/wallet";
import { parseTokenSendCommand } from "@/lib/txc/send-command";
import {
  bulkSendToken,
  MEMPOOL_CHAIN_LIMIT,
  STM_BATCH_SIZE,
  isSendToManyActive,
  type BulkTokenRecipient,
  type BulkTokenResult,
} from "@/lib/txc/token-bulk";
import { TXC_EXPLORER_TX } from "@/lib/txc/network";
import { formatOmniAmount, toOmniUnits } from "@/lib/txc/omni";

interface Props {
  account: AccountKey;
  propertyId: number;
  divisible: boolean;
  tokenName: string;
  /** Raw integer units currently held. */
  balanceRaw: string;
  onDone: () => void;
}

export function BulkTokenSend({
  account,
  propertyId,
  divisible,
  tokenName,
  balanceRaw,
  onDone,
}: Props) {
  const [rows, setRows] = useState<BulkTokenRecipient[]>([
    { address: "", amount: "" },
    { address: "", amount: "" },
  ]);
  const [command, setCommand] = useState("");
  const [mode, setMode] = useState<"paste" | "rows">("paste");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [results, setResults] = useState<BulkTokenResult[] | null>(null);
  const [stm, setStm] = useState(false);
  useEffect(() => {
    void isSendToManyActive().then(setStm);
  }, []);

  const parsed = useMemo<{ list: BulkTokenRecipient[]; error: string | null }>(() => {
    try {
      if (mode === "paste") {
        if (!command.trim()) return { list: [], error: null };
        return { list: parseTokenSendCommand(command), error: null };
      }
      const list = rows
        .filter((r) => r.address.trim() || r.amount.trim())
        .map((r) => ({ address: r.address.trim(), amount: r.amount.trim() }));
      return { list, error: null };
    } catch (e) {
      return { list: [], error: e instanceof Error ? e.message : "Could not parse list" };
    }
  }, [mode, command, rows]);

  const totals = useMemo(() => {
    let units = 0n;
    try {
      for (const r of parsed.list) units += toOmniUnits(r.amount, divisible ? 8 : 0);
    } catch {
      return { units: null as bigint | null };
    }
    return { units };
  }, [parsed.list, divisible]);

  // One entry per broadcast transaction, in order — recipients sharing a txid collapse together.
  const txGroups = useMemo(() => {
    const groups: { txid: string; count: number }[] = [];
    for (const r of results ?? []) {
      if (!r.txid) continue;
      const last = groups[groups.length - 1];
      if (last && last.txid === r.txid) last.count++;
      else groups.push({ txid: r.txid, count: 1 });
    }
    return groups;
  }, [results]);

  const balanceUnits = (() => {
    try {
      return BigInt(balanceRaw);
    } catch {
      return 0n;
    }
  })();
  const overBalance = totals.units !== null && totals.units > balanceUnits;
  // Omni only reads legacy outputs — segwit recipients would silently lose the transfer.
  const segwitCount = parsed.list.filter((r) => /^txc1/i.test(r.address.trim())).length;

  const run = async () => {
    const list = parsed.list;
    if (list.length === 0) {
      toast.error("Add at least one recipient");
      return;
    }
    const total = totals.units !== null ? formatOmniAmount(totals.units, divisible) : "?";
    if (
      !confirm(
        `Send ${total} "${tokenName}" (Omni token #${propertyId}) to ${list.length} recipient${list.length === 1 ? "" : "s"}?\n\n` +
          (stm
            ? `Multi-send: ${Math.ceil(list.length / STM_BATCH_SIZE)} transaction(s) with up to ${STM_BATCH_SIZE} recipients each.`
            : `${list.length} separate transactions will be broadcast, each with a TXC dust output + fee.`),
      )
    ) {
      return;
    }
    setBusy(true);
    setResults(null);
    setProgress({ done: 0, total: list.length });
    try {
      const res = await bulkSendToken({
        account,
        propertyId,
        divisible,
        recipients: list,
        onProgress: (done, t) => setProgress({ done, total: t }),
      });
      setResults(res);
      const ok = res.filter((r) => r.txid).length;
      const failed = res.length - ok;
      if (failed === 0 && ok === list.length) {
        toast.success(`Sent ${tokenName} to ${ok} recipients`);
        onDone();
      } else {
        toast.error(`${ok} sent, stopped after a failure — review the list below`);
        onDone();
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Bulk send failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      <Tabs value={mode} onValueChange={(v) => setMode(v as "paste" | "rows")}>
        <TabsList className="grid w-full grid-cols-2">
          <TabsTrigger value="paste">Paste list</TabsTrigger>
          <TabsTrigger value="rows">Rows</TabsTrigger>
        </TabsList>

        <TabsContent value="paste" className="space-y-1 pt-3">
          <Label htmlFor="bulk-cmd" className="text-xs">
            One recipient per line — address,amount (or JSON)
          </Label>
          <Textarea
            id="bulk-cmd"
            value={command}
            onChange={(e) => setCommand(e.target.value)}
            rows={7}
            spellCheck={false}
            placeholder={'T… 250\nT… 1250.50\n\nT…,250\nT…,1250.50\n\nor {"T…": 250, "T…": 1250.5}'}
            className="font-mono text-xs"
          />
        </TabsContent>

        <TabsContent value="rows" className="space-y-2 pt-3">
          {rows.map((r, i) => (
            <div key={i} className="flex items-center gap-2">
              <Input
                value={r.address}
                onChange={(e) =>
                  setRows((rs) => rs.map((x, j) => (j === i ? { ...x, address: e.target.value } : x)))
                }
                placeholder="T… (legacy only)"
                className="min-w-0 flex-1 font-mono text-xs"
              />
              <Input
                value={r.amount}
                onChange={(e) =>
                  setRows((rs) => rs.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))
                }
                placeholder={divisible ? "0.00" : "0"}
                inputMode="decimal"
                className="w-28 text-xs"
              />
              <Button
                size="sm"
                variant="ghost"
                className="h-8 w-8 shrink-0 p-0"
                onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}
                title="Remove"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            </div>
          ))}
          <Button
            size="sm"
            variant="outline"
            onClick={() => setRows((rs) => [...rs, { address: "", amount: "" }])}
          >
            <Plus className="mr-1 h-3.5 w-3.5" /> Add recipient
          </Button>
        </TabsContent>
      </Tabs>

      {parsed.error && <p className="text-xs text-destructive">{parsed.error}</p>}

      {parsed.list.length > 0 && (
        <div className="rounded-md border border-border px-3 py-2 text-xs">
          <div className="flex justify-between">
            <span className="text-muted-foreground">Recipients</span>
            <span className="font-mono">{parsed.list.length}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted-foreground">Total</span>
            <span className="font-mono">
              {totals.units !== null ? formatOmniAmount(totals.units, divisible) : "—"} {tokenName}
            </span>
          </div>
          {overBalance && (
            <p className="pt-1 text-destructive">Total exceeds your token balance.</p>
          )}
          {segwitCount > 0 && (
            <p className="pt-1 text-destructive">
              {segwitCount} segwit (txc1…) recipient{segwitCount === 1 ? "" : "s"} in this list —
              Omni can&apos;t deliver tokens to those. Replace them with T… addresses.
            </p>
          )}
          <p className="pt-1 text-muted-foreground">
            {stm
              ? `Multi-send on: ${Math.ceil(parsed.list.length / STM_BATCH_SIZE)} transaction(s), up to ${STM_BATCH_SIZE} recipients each (the most the node relays per transaction).`
              : "Multi-send not active on the network yet — one transaction per recipient."}
          </p>
          {parsed.list.length > (stm ? MEMPOOL_CHAIN_LIMIT * STM_BATCH_SIZE : MEMPOOL_CHAIN_LIMIT) && (
            <p className="pt-1 text-amber-600 dark:text-amber-400">
              Over {MEMPOOL_CHAIN_LIMIT} payouts may hit the node&apos;s unconfirmed-chain limit.
              Send in batches, or wait for a confirmation partway through.
            </p>
          )}
        </div>
      )}

      {busy && progress.total > 0 && (
        <div className="space-y-1">
          <Progress value={(progress.done / progress.total) * 100} />
          <p className="text-center text-[11px] text-muted-foreground">
            Broadcasting {progress.done} / {progress.total}
          </p>
        </div>
      )}

      <Button
        onClick={run}
        disabled={
          busy || parsed.list.length === 0 || !!parsed.error || overBalance || segwitCount > 0
        }
        className="w-full"
      >
        {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <SendIcon className="mr-2 h-4 w-4" />}
        Send to {parsed.list.length || 0} recipient{parsed.list.length === 1 ? "" : "s"}
      </Button>

      {results && (
        <div className="space-y-1">
          {results.find((r) => r.error) && (
            <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              <p className="font-medium">Why it stopped:</p>
              <p className="break-words font-mono">{results.find((r) => r.error)?.error}</p>
            </div>
          )}
          {/* One row per actual transaction, with its txid — recipients share a txid. */}
          {txGroups.map((g, i) => (
            <div
              key={g.txid}
              className="flex items-center gap-2 rounded-md border border-border px-2 py-1.5 text-[11px]"
            >
              <span className="shrink-0 font-medium">Tx {i + 1}</span>
              <span className="min-w-0 flex-1 truncate font-mono">{g.txid}</span>
              <span className="shrink-0 text-muted-foreground">
                {g.count} {g.count === 1 ? "recipient" : "recipients"}
              </span>
              <Button
                size="sm"
                variant="ghost"
                className="h-6 w-6 shrink-0 p-0"
                title="Copy transaction ID"
                onClick={() => {
                  navigator.clipboard.writeText(g.txid);
                  toast.success("Transaction ID copied");
                }}
              >
                <Copy className="h-3 w-3" />
              </Button>
              <a
                href={TXC_EXPLORER_TX(g.txid)}
                target="_blank"
                rel="noreferrer"
                className="shrink-0 text-emerald-600 dark:text-emerald-400"
                title="View on explorer"
              >
                <ExternalLink className="h-3 w-3" />
              </a>
            </div>
          ))}
          {txGroups.length > 0 && (
            <p className="text-[10px] text-muted-foreground">
              {txGroups.length} transaction{txGroups.length === 1 ? "" : "s"} broadcast.
              Click a transaction ID to copy it, or the ↗ to view it on the explorer.
            </p>
          )}
          {results.map((r, i) => (
            <div
              key={`${r.address}-${i}`}
              className="flex items-center justify-between gap-2 rounded-md border border-border px-2 py-1.5 text-[11px]"
            >
              <span className="min-w-0 flex-1 truncate font-mono">{r.address}</span>
              <span className="shrink-0 font-mono">{r.amount}</span>
              {r.txid ? (
                <span className="shrink-0 text-emerald-600 dark:text-emerald-400" title={r.txid}>
                  <CheckCircle2 className="h-3.5 w-3.5" />
                </span>
              ) : (
                <span className="shrink-0 text-destructive" title={r.error}>
                  <XCircle className="h-3.5 w-3.5" />
                </span>
              )}
            </div>
          ))}
        </div>
      )}

      <p className="text-[11px] text-muted-foreground">
        Each multi-send transaction pays up to {STM_BATCH_SIZE} people; longer lists are split
        into several transactions automatically. Change is chained locally, so you don&apos;t wait
        for confirmations between them.
      </p>
    </div>
  );
}
