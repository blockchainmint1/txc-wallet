// HME Vault offline signing: pair by QR, build an unsigned send, show it as
// a (cycling) QR for Vault to sign, scan the signed result back, broadcast.
import { useEffect, useMemo, useRef, useState } from "react";
import QRCode from "qrcode";
import { Scanner } from "@yudiel/react-qr-scanner";
import { Loader2, ShieldCheck, Trash2, ScanLine, RefreshCw } from "lucide-react";
import { toast } from "sonner";

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  buildVaultPsbt,
  checkSignedTx,
  discoverVault,
  GAP,
  loadPairings,
  parsePairing,
  PartCollector,
  removePairing,
  savePairing,
  toParts,
  type UnsignedVaultTx,
  type VaultAddress,
  type VaultPairing,
  type VaultScanProgress,
} from "@/lib/txc/vault-signer";
import { Progress } from "@/components/ui/progress";
import { TXC_EXPLORER_TX } from "@/lib/txc/network";
import { VaultBulkTokenPanel } from "./VaultBulkTokenPanel";
import { satsToTxc } from "@/lib/txc/units";

type Step = "home" | "pair" | "bulk" | "send" | "show" | "scanSigned" | "done";

export function MultiScanner({ onText, hint }: { onText: (t: string) => void; hint: string }) {
  const col = useRef(new PartCollector());
  const [held, setHeld] = useState<number[]>([]);
  const [total, setTotal] = useState(0);
  const [camErr, setCamErr] = useState("");
  const [elapsed, setElapsed] = useState(0);
  const [showPaste, setShowPaste] = useState(false);
  const [paste, setPaste] = useState("");

  useEffect(() => {
    const t = setInterval(() => setElapsed((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, []);

  const feed = (raw: string) => {
    const text = raw.trim();
    if (!text) return;
    try {
      const done = col.current.add(text);
      if (done) onText(done);
      else {
        setHeld(col.current.held);
        setTotal(col.current.total);
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Bad QR");
    }
  };

  const got = held.length;
  return (
    <div className="space-y-2">
      <div className="overflow-hidden rounded-md border border-border">
        <Scanner
          onScan={(r) => {
            const raw = r[0]?.rawValue;
            if (raw) feed(raw);
          }}
          onError={(e) => setCamErr(e instanceof Error ? e.message : "Camera failed to start")}
          allowMultiple
          scanDelay={150}
          constraints={{ facingMode: "environment", width: { ideal: 1920 }, height: { ideal: 1080 } }}
          styles={{ container: { width: "100%" } }}
        />
        <div className="space-y-1.5 bg-muted/40 px-2 py-1.5 text-xs text-muted-foreground">
          {camErr ? (
            <p className="text-destructive">Camera problem: {camErr}. Check the browser's camera permission for this site.</p>
          ) : total > 0 ? (
            <>
              <div className="flex items-center justify-between">
                <span className="font-medium text-foreground">
                  Captured {got} of {total} parts
                </span>
                <span>{Math.round((got / total) * 100)}%</span>
              </div>
              <Progress value={(got / total) * 100} className="h-1.5" />
              {total <= 40 && (
                <div className="flex flex-wrap gap-0.5 pt-0.5">
                  {Array.from({ length: total }, (_, i) => (
                    <span
                      key={i}
                      className={`h-2 w-2 rounded-sm ${held.includes(i + 1) ? "bg-primary" : "bg-muted-foreground/25"}`}
                      title={`Part ${i + 1}`}
                    />
                  ))}
                </div>
              )}
              <p>Keep pointing — the QR cycles through the parts.</p>
            </>
          ) : (
            <>
              <p className="flex items-center gap-1.5">
                <span className="relative flex h-2 w-2">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary opacity-60" />
                  <span className="relative inline-flex h-2 w-2 rounded-full bg-primary" />
                </span>
                Camera is on — looking for a QR code…
              </p>
              <p>{hint}</p>
              {elapsed >= 8 && (
                <p className="text-amber-600 dark:text-amber-400">
                  Nothing yet? Fill the square with the QR, hold steady, and turn the phone's brightness up.
                </p>
              )}
            </>
          )}
        </div>
      </div>
      <button
        type="button"
        className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
        onClick={() => setShowPaste((s) => !s)}
      >
        {showPaste ? "Hide text option" : "Camera not working? Paste the code as text"}
      </button>
      {showPaste && (
        <div className="space-y-1.5">
          <textarea
            value={paste}
            onChange={(e) => setPaste(e.target.value)}
            placeholder='Paste what Vault shows as text (starts with {"hmvault":1… or HMQR2:…)'
            className="h-20 w-full rounded-md border border-border bg-background p-2 font-mono text-xs"
          />
          <Button size="sm" variant="outline" className="w-full" disabled={!paste.trim()} onClick={() => feed(paste)}>
            Use pasted code
          </Button>
        </div>
      )}
    </div>
  );
}

export function CyclingQr({ text }: { text: string }) {
  const parts = useMemo(() => toParts(text), [text]);
  const [i, setI] = useState(0);
  const [img, setImg] = useState("");
  useEffect(() => {
    if (parts.length < 2) return;
    const t = setInterval(() => setI((x) => (x + 1) % parts.length), 700);
    return () => clearInterval(t);
  }, [parts]);
  useEffect(() => {
    QRCode.toDataURL(parts[i], { width: 340, margin: 1, errorCorrectionLevel: "L" }).then(setImg);
  }, [parts, i]);
  return (
    <div className="flex flex-col items-center gap-1">
      {img && <img src={img} alt="Unsigned transaction QR" className="rounded bg-background p-1" />}
      {parts.length > 1 && (
        <span className="text-xs text-muted-foreground">
          Part {i + 1} of {parts.length} — keep Vault pointed at it until it says done
        </span>
      )}
    </div>
  );
}

export function VaultSignerDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const [pairings, setPairings] = useState<VaultPairing[]>([]);
  const [active, setActive] = useState<VaultPairing | null>(null);
  const [addrs, setAddrs] = useState<VaultAddress[] | null>(null);
  const [balance, setBalance] = useState<number | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanProg, setScanProg] = useState<VaultScanProgress | null>(null);
  const [scanPhase, setScanPhase] = useState<"addresses" | "balances">("addresses");
  const [step, setStep] = useState<Step>("home");
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [feeRate, setFeeRate] = useState("1");
  const [busy, setBusy] = useState(false);
  const [unsigned, setUnsigned] = useState<UnsignedVaultTx | null>(null);
  const [txid, setTxid] = useState("");
  const [err, setErr] = useState("");

  useEffect(() => {
    if (open) {
      setPairings(loadPairings());
      setStep("home");
      setErr("");
    }
  }, [open]);

  const scan = async (p: VaultPairing) => {
    setActive(p);
    setScanning(true);
    setAddrs(null);
    setBalance(null);
    setScanProg(null);
    setScanPhase("addresses");
    try {
      const list = await discoverVault(p, setScanProg);
      setAddrs(list);
      setScanPhase("balances");
      const { esplora, addressBalanceSats } = await import("@/lib/txc/esplora");
      let sum = 0;
      for (const a of list.filter((x) => x.used)) {
        sum += addressBalanceSats(await esplora.addressInfo(a.address)).confirmed;
      }
      setBalance(sum);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't load Vault balance");
    } finally {
      setScanning(false);
      setScanProg(null);
    }
  };

  const nextReceive = addrs?.find((a) => a.branch === 0 && !a.used && a.purpose === "44");

  const build = async (sendAll = false) => {
    if (!active || !addrs) return;
    setBusy(true);
    setErr("");
    try {
      const { validateTxcAddress } = await import("@/lib/txc/wallet");
      if (!(await validateTxcAddress(to.trim()))) throw new Error("That recipient address isn't valid.");
      const sats = Math.round(Number(amount) * 1e8);
      if (!sendAll && !(sats > 0)) throw new Error("Enter an amount.");
      const fr = Number(feeRate);
      if (!(fr >= 1 && fr <= 1000)) throw new Error("Fee rate should be between 1 and 1000.");
      const u = await buildVaultPsbt({ pairing: active, addresses: addrs, to: to.trim(), amountSats: sats, feeRate: fr, sendAll });
      setUnsigned(u);
      setStep("show");
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Couldn't build the transaction");
    } finally {
      setBusy(false);
    }
  };

  const onSigned = async (text: string) => {
    if (!unsigned || busy) return;
    setBusy(true);
    setErr("");
    try {
      const hex = await checkSignedTx(unsigned.psbtBase64, text);
      const { esplora } = await import("@/lib/txc/esplora");
      const id = await esplora.broadcast(hex);
      setTxid(id);
      setStep("done");
      toast.success("Sent! Signed by your Vault.");
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Broadcast failed");
      setStep("show");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><ShieldCheck className="h-5 w-5" /> HME Vault signing</DialogTitle>
          <DialogDescription>
            Your phone's Vault keeps the keys offline. This wallet prepares the payment, Vault signs it by QR, and we send it.
          </DialogDescription>
        </DialogHeader>

        {err && <div className="rounded-md border border-destructive/40 bg-destructive/10 p-2 text-xs text-destructive">{err}</div>}

        {step === "home" && (
          <div className="space-y-3">
            {pairings.length === 0 && (
              <p className="text-sm text-muted-foreground">No Vault linked yet. In Vault, open your seed and show the <b>pairing QR</b>, then tap below.</p>
            )}
            {pairings.map((p) => (
              <div key={p.fp} className="rounded-md border border-border p-3">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-sm font-medium">{p.label}</div>
                    <div className="font-mono text-[11px] text-muted-foreground">ID {p.fp}</div>
                  </div>
                  <div className="flex gap-1">
                    <Button size="sm" variant="outline" onClick={() => scan(p)} disabled={scanning}>
                      {scanning && active?.fp === p.fp ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
                    </Button>
                    <Button size="sm" variant="ghost" title="Unlink" onClick={() => { if (confirm("Unlink this Vault? (Your coins stay safe in Vault.)")) { removePairing(p.fp); setPairings(loadPairings()); if (active?.fp === p.fp) setActive(null); } }}>
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
                {active?.fp === p.fp && (
                  <div className="mt-2 space-y-2 text-sm">
                    {scanning ? (
                      <div className="space-y-1.5">
                        <div className="flex items-center gap-2 text-xs text-muted-foreground">
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          {scanPhase === "balances" || !scanProg ? (
                            <span>Adding up balances…</span>
                          ) : (
                            <span>
                              Scanning {scanProg.label} addresses ({scanProg.chain} of {scanProg.chains}) —{" "}
                              {scanProg.checked} checked, {scanProg.found} in use
                            </span>
                          )}
                        </div>
                        <Progress
                          value={
                            scanPhase === "balances" || !scanProg
                              ? 95
                              : Math.min(
                                  95,
                                  ((scanProg.chain - 1 + scanProg.empty / GAP) / scanProg.chains) * 100,
                                )
                          }
                        />
                        <p className="text-xs text-muted-foreground">
                          First scan checks each address on the explorer — usually under a minute.
                        </p>
                      </div>
                    ) : balance != null && (
                      <>
                        <div>Balance: <span className="font-mono font-semibold">{satsToTxc(balance)} TXC</span></div>
                        {nextReceive && <div className="break-all text-xs">Receive to: <span className="font-mono">{nextReceive.address}</span></div>}
                        <Button size="sm" className="w-full" onClick={() => { setErr(""); setStep("send"); }}>Send with Vault</Button>
                        <Button size="sm" variant="outline" className="w-full" onClick={() => { setErr(""); setStep("bulk"); }}>Bulk TSD / tokens with Vault</Button>
                      </>
                    )}
                  </div>
                )}
              </div>
            ))}
            <Button variant="outline" className="w-full" onClick={() => { setErr(""); setStep("pair"); }}>
              <ScanLine className="mr-2 h-4 w-4" /> Link a Vault (scan pairing QR)
            </Button>
          </div>
        )}

        {step === "pair" && (
          <div className="space-y-2">
            <MultiScanner
              hint="Point the camera at Vault's pairing QR."
              onText={(t) => {
                try {
                  const p = parsePairing(t);
                  savePairing(p);
                  setPairings(loadPairings());
                  setStep("home");
                  toast.success("Vault linked");
                  scan(p);
                } catch (e) {
                  setErr(e instanceof Error ? e.message : "Bad pairing QR");
                }
              }}
            />
            <Button variant="ghost" className="w-full" onClick={() => setStep("home")}>Back</Button>
          </div>
        )}

        {step === "bulk" && active && addrs && (
          <VaultBulkTokenPanel pairing={active} addresses={addrs} onBack={() => setStep("home")} />
        )}

        {step === "send" && (
          <div className="space-y-3">
            <div className="space-y-1">
              <Label className="text-xs">Send to</Label>
              <Input value={to} onChange={(e) => setTo(e.target.value)} placeholder="T… or txc1q…" className="font-mono text-xs" />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Amount (TXC)</Label>
              <div className="flex gap-2">
                <Input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" placeholder="0.00" />
                <Button variant="outline" disabled={busy} onClick={() => build(true)}>Send all</Button>
              </div>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Fee (sat/vB)</Label>
              <Input value={feeRate} onChange={(e) => setFeeRate(e.target.value)} inputMode="decimal" />
            </div>
            <Button className="w-full" disabled={busy} onClick={() => build(false)}>
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} Prepare for Vault
            </Button>
            <Button variant="ghost" className="w-full" onClick={() => setStep("home")}>Back</Button>
          </div>
        )}

        {step === "show" && unsigned && (
          <div className="space-y-3">
            <p className="text-sm"><b>1.</b> In Vault, choose <b>Sign</b> → <b>TXC</b>, then scan this:</p>
            <CyclingQr text={unsigned.psbtBase64} />
            <div className="rounded-md bg-muted/40 p-2 text-xs">
              Fee {satsToTxc(unsigned.feeSats)} TXC{unsigned.changeAddress && <> · change {satsToTxc(unsigned.changeSats)} TXC back to your Vault</>}
            </div>
            <p className="text-sm"><b>2.</b> Check the details on Vault, approve, then scan Vault's signed QR:</p>
            <Button className="w-full" onClick={() => { setErr(""); setStep("scanSigned"); }}>
              <ScanLine className="mr-2 h-4 w-4" /> Scan signed QR from Vault
            </Button>
            <Button variant="ghost" className="w-full" onClick={() => setStep("send")}>Cancel</Button>
          </div>
        )}

        {step === "scanSigned" && (
          <div className="space-y-2">
            {busy ? (
              <p className="flex items-center gap-2 text-sm"><Loader2 className="h-4 w-4 animate-spin" /> Sending…</p>
            ) : (
              <MultiScanner hint="Point the camera at Vault's signed QR." onText={onSigned} />
            )}
            <Button variant="ghost" className="w-full" onClick={() => setStep("show")}>Back</Button>
          </div>
        )}

        {step === "done" && (
          <div className="space-y-3 text-sm">
            <p>Sent! Transaction ID:</p>
            <a href={TXC_EXPLORER_TX(txid)} target="_blank" rel="noreferrer" className="block break-all font-mono text-xs text-primary hover:underline">{txid}</a>
            <Button className="w-full" onClick={() => { setStep("home"); setTo(""); setAmount(""); setUnsigned(null); if (active) scan(active); }}>Done</Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
