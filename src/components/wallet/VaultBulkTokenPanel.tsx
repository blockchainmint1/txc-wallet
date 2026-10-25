// Bulk Omni token send (e.g. TSD payroll) signed by HME Vault over QR.
// Splits the list into batches of 7; each batch is one Vault signing.
// Batch N+1 spends batch N's change, so no confirmation wait is needed.
import { useEffect, useMemo, useState } from "react";
import { Loader2, ScanLine, ExternalLink } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { omniGetAllBalances, omniGetProperty } from "@/lib/omni.functions";
import { parseTokenSendCommand } from "@/lib/txc/send-command";
import { validateBulkTokenList } from "@/lib/txc/token-bulk";
import { toOmniUnits, formatOmniAmount } from "@/lib/txc/omni";
import { omniBalanceToRawUnits } from "@/lib/txc/tokens";
import { TXC_EXPLORER_TX } from "@/lib/txc/network";
import { satsToTxc } from "@/lib/txc/units";
import {
  buildVaultTokenBatch,
  checkSignedTx,
  chunkRecipients,
  estimateTokenBatchFee,
  VAULT_DUST,
  type TokenBatch,
  type VaultAddress,
  type VaultPairing,
} from "@/lib/txc/vault-signer";
import { CyclingQr, MultiScanner } from "./VaultSignerDialog";

interface Holder { addr: VaultAddress; units: bigint; txc: number }
type Rcpt = { address: string; units: bigint };

export function VaultBulkTokenPanel({
  pairing,
  addresses,
  onBack,
}: {
  pairing: VaultPairing;
  addresses: VaultAddress[];
  onBack: () => void;
}) {
  const [propertyId, setPropertyId] = useState("39");
  const [divisible, setDivisible] = useState(true);
  const [name, setName] = useState("TSD");
  const [holders, setHolders] = useState<Holder[] | null>(null);
  const [holderIdx, setHolderIdx] = useState(0);
  const [list, setList] = useState("");
  const [feeRate, setFeeRate] = useState("1");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  const [batches, setBatches] = useState<Rcpt[][] | null>(null);
  const [cur, setCur] = useState(0);
  const [current, setCurrent] = useState<TokenBatch | null>(null);
  const [prev, setPrev] = useState<{ hex: string; vout: number; value: number } | undefined>();
  const [scanning, setScanning] = useState(false);
  const [sent, setSent] = useState<{ txid: string; n: number }[]>([]);

  // Load token balances on the Vault's legacy addresses.
  useEffect(() => {
    let cancel = false;
    const pid = Number(propertyId);
    if (!Number.isInteger(pid) || pid < 1) return;
    setHolders(null);
    (async () => {
      const prop = await omniGetProperty({ data: { propertyId: pid } });
      if (!cancel && prop.data) {
        setDivisible(!!prop.data.divisible);
        setName(prop.data.name || `#${pid}`);
      }
      const { esplora, addressBalanceSats } = await import("@/lib/txc/esplora");
      const out: Holder[] = [];
      for (const a of addresses.filter((x) => x.used && x.purpose === "44")) {
        const r = await omniGetAllBalances({ data: { address: a.address } });
        const row = r.data.find((b) => b.propertyid === pid);
        const units = row ? omniBalanceToRawUnits(row.balance) : 0n;
        if (units > 0n) {
          const txc = addressBalanceSats(await esplora.addressInfo(a.address)).confirmed;
          out.push({ addr: a, units, txc });
        }
      }
      out.sort((l, r) => (r.units > l.units ? 1 : -1));
      if (!cancel) { setHolders(out); setHolderIdx(0); }
    })().catch((e) => !cancel && setErr(e instanceof Error ? e.message : "Couldn't load token balances"));
    return () => { cancel = true; };
  }, [propertyId, addresses]);

  const holder = holders?.[holderIdx];

  const plan = useMemo(() => {
    if (!batches) return null;
    const fr = Number(feeRate) || 1;
    const txcNeeded = batches.reduce((s, b) => s + b.length * VAULT_DUST + estimateTokenBatchFee(1, b.length, fr), 0);
    return { txcNeeded };
  }, [batches, feeRate]);

  const prepare = async () => {
    setErr("");
    try {
      if (!holder) throw new Error(`None of your Vault's T… addresses hold ${name}.`);
      const rows = parseTokenSendCommand(list);
      if (rows.length === 0) throw new Error("Paste at least one recipient.");
      const v = await validateBulkTokenList(rows, divisible);
      if (v.errors.length) throw new Error(v.errors.slice(0, 3).join("\n"));
      if (v.totalUnits > holder.units)
        throw new Error(`Total ${formatOmniAmount(v.totalUnits, divisible)} is more than this address holds (${formatOmniAmount(holder.units, divisible)}).`);
      const rcpts = v.normalized.map((r) => ({ address: r.address, units: toOmniUnits(r.amount, divisible ? 8 : 0) }));
      setBatches(chunkRecipients(rcpts));
      setCur(0);
      setSent([]);
      setPrev(undefined);
      setCurrent(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Check your list");
    }
  };

  const buildCurrent = async () => {
    if (!batches || !holder) return;
    setBusy(true);
    setErr("");
    try {
      const b = await buildVaultTokenBatch({
        pairing,
        holder: holder.addr,
        propertyId: Number(propertyId),
        recipients: batches[cur],
        feeRate: Number(feeRate) || 1,
        prev,
      });
      setCurrent(b);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Couldn't prepare this batch");
    } finally {
      setBusy(false);
    }
  };

  const onSigned = async (text: string) => {
    if (!current || !batches || busy) return;
    setBusy(true);
    setScanning(false);
    setErr("");
    try {
      const hex = await checkSignedTx(current.psbtBase64, text);
      const { esplora } = await import("@/lib/txc/esplora");
      const txid = await esplora.broadcast(hex);
      setSent((s) => [...s, { txid, n: batches[cur].length }]);
      setPrev({ hex, vout: current.changeVout, value: current.changeValue });
      setCurrent(null);
      setCur((c) => c + 1);
      toast.success(`Batch ${cur + 1} of ${batches.length} sent`);
    } catch (e) {
      const raw = e instanceof Error ? e.message : "broadcast failed";
      const stale = /missingorspent|mempool-conflict|missing-inputs|already spent/i.test(raw);
      if (stale) {
        // The coins this batch used were spent by another transaction meanwhile.
        // Throw away the old signing request so the next one uses fresh coins.
        setCurrent(null);
        setErr(
          `Batch ${cur + 1} wasn't sent: the TXC coins it used were already spent by another transaction from this address (${raw}). ` +
            `Nothing was lost and nothing later was sent. Wait for your other pending sends from this address to confirm, then tap "Prepare batch ${cur + 1}" to build a fresh one and sign it again in Vault.`,
        );
      } else {
        setErr(`Batch ${cur + 1} wasn't sent: ${raw}. Nothing later was sent — you can rescan or stop here.`);
      }
    } finally {
      setBusy(false);
    }
  };

  const allDone = batches && cur >= batches.length;

  return (
    <div className="space-y-3">
      {err && <div className="whitespace-pre-line rounded-md border border-destructive/40 bg-destructive/10 p-2 text-xs text-destructive">{err}</div>}

      {!batches && (
        <>
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <Label className="text-xs">Token #</Label>
              <Input value={propertyId} onChange={(e) => setPropertyId(e.target.value.replace(/\D/g, ""))} />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Fee (sat/vB)</Label>
              <Input value={feeRate} onChange={(e) => setFeeRate(e.target.value)} inputMode="decimal" />
            </div>
          </div>
          <div className="text-xs">
            {holders === null ? (
              <span className="flex items-center gap-1 text-muted-foreground"><Loader2 className="h-3 w-3 animate-spin" /> Finding {name} on your Vault…</span>
            ) : holders.length === 0 ? (
              <span className="text-destructive">No {name} found on your Vault's T… addresses.</span>
            ) : (
              <div className="space-y-1">
                <Label className="text-xs">Send from</Label>
                <select className="w-full rounded-md border border-input bg-background p-2 font-mono text-[11px]" value={holderIdx} onChange={(e) => setHolderIdx(Number(e.target.value))}>
                  {holders.map((h, i) => (
                    <option key={h.addr.address} value={i}>
                      {h.addr.address.slice(0, 10)}… — {formatOmniAmount(h.units, divisible)} {name} · {satsToTxc(h.txc)} TXC
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Recipients (address,amount — one per line)</Label>
            <Textarea rows={7} value={list} onChange={(e) => setList(e.target.value)} placeholder={"T…address,250\nT…address,1250.50"} className="font-mono text-xs" />
          </div>
          <Button className="w-full" onClick={prepare} disabled={!holder}>Check list</Button>
          <Button variant="ghost" className="w-full" onClick={onBack}>Back</Button>
        </>
      )}

      {batches && (
        <>
          <div className="rounded-md bg-muted/40 p-2 text-xs">
            {batches.reduce((s, b) => s + b.length, 0)} people → <b>{batches.length} Vault signing{batches.length > 1 ? "s" : ""}</b> (up to 7 people each).
            {plan && <> About {satsToTxc(plan.txcNeeded)} TXC total for markers + fees.</>}
          </div>

          <ol className="space-y-1 text-xs">
            {batches.map((b, i) => (
              <li key={i} className="flex items-center justify-between gap-2">
                <span>Batch {i + 1} — {b.length} {b.length === 1 ? "person" : "people"}</span>
                {sent[i] ? (
                  <a href={TXC_EXPLORER_TX(sent[i].txid)} target="_blank" rel="noreferrer" className="flex items-center gap-1 font-mono text-primary hover:underline">
                    {sent[i].txid.slice(0, 12)}… <ExternalLink className="h-3 w-3" />
                  </a>
                ) : i === cur ? <span className="text-primary">now</span> : <span className="text-muted-foreground">waiting</span>}
              </li>
            ))}
          </ol>

          {!allDone && !current && (
            <Button className="w-full" onClick={buildCurrent} disabled={busy}>
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} Prepare batch {cur + 1} of {batches.length}
            </Button>
          )}

          {!allDone && current && !scanning && (
            <div className="space-y-2">
              <p className="text-sm"><b>Batch {cur + 1} of {batches.length}.</b> In Vault choose <b>Sign → TXC</b> and scan:</p>
              <CyclingQr text={current.psbtBase64} />
              <p className="text-xs text-muted-foreground">Fee {satsToTxc(current.feeSats)} TXC</p>
              <Button className="w-full" onClick={() => setScanning(true)} disabled={busy}>
                {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <ScanLine className="mr-2 h-4 w-4" />} Scan signed QR from Vault
              </Button>
            </div>
          )}

          {scanning && (
            <div className="space-y-2">
              <MultiScanner hint={`Point the camera at Vault's signed QR for batch ${cur + 1}.`} onText={onSigned} />
              <Button variant="ghost" className="w-full" onClick={() => setScanning(false)}>Back to QR</Button>
            </div>
          )}

          {allDone && <p className="text-sm font-medium">All {batches.length} batches sent.</p>}
          <Button variant="ghost" className="w-full" onClick={() => { if (sent.length && !allDone && !confirm("Stop here? Batches already sent stay sent.")) return; setBatches(null); }}>
            {allDone ? "Done" : "Stop"}
          </Button>
        </>
      )}
    </div>
  );
}
