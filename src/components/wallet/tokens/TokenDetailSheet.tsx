// Token detail sheet — opens when a token row is tapped. Shows metadata
// and exposes Send / Mint / Burn actions. Mint+Burn are gated on the
// connected account being the issuer of a managed property.
import { useEffect, useState } from "react";
import { Loader2, Send as SendIcon, Sparkles, Flame, ExternalLink, Users } from "lucide-react";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import type { AccountKey } from "@/lib/txc/wallet";
import type { OmniProperty } from "@/lib/omni.functions";
import {
  formatTokenAmount,
  tokenLabel,
  canMintBurn,
} from "@/lib/txc/tokens";
import { fetchTokenUsdPrice, tokenUsdValue, formatUsd } from "@/lib/txc/price";
import { sendToken, mintToken, burnToken } from "@/lib/txc/token-send";
import { BulkTokenSend } from "./BulkTokenSend";

import { TXC_EXPLORER_TX, TXC_EXPLORER_ADDR } from "@/lib/txc/network";
import { satsToTxc } from "@/lib/txc/units";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  account: AccountKey;
  propertyId: number;
  property: OmniProperty | null;
  balanceRaw: string;
  onAfterAction?: () => void;
}

export function TokenDetailSheet({
  open,
  onOpenChange,
  account,
  propertyId,
  property,
  balanceRaw,
  onAfterAction,
}: Props) {
  const name = tokenLabel(property, propertyId);
  const amount = formatTokenAmount(balanceRaw, property);
  const divisible = property?.divisible ?? true;
  const owned = property?.issuer === account.address;
  const mintable = canMintBurn(property, account.address);
  const [usdPrice, setUsdPrice] = useState<number | null>(null);
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    fetchTokenUsdPrice(propertyId).then((p) => { if (!cancelled) setUsdPrice(p); });
    return () => { cancelled = true; };
  }, [open, propertyId]);
  const usdValue = tokenUsdValue(balanceRaw, divisible, usdPrice);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-md">
        <SheetHeader className="space-y-1">
          <SheetTitle className="flex items-center gap-2">
            {name}
            <span className="text-xs font-normal text-muted-foreground">#{propertyId}</span>
            {owned && (
              <Badge variant="outline" className="border-primary/40 text-[10px] text-primary">
                owned
              </Badge>
            )}
            {mintable && (
              <Badge variant="outline" className="border-emerald-500/40 text-[10px] text-emerald-600 dark:text-emerald-400">
                managed
              </Badge>
            )}
          </SheetTitle>
          <SheetDescription>
            Balance: <span className="font-mono">{amount}</span>
            {usdValue != null && (
              <span className="ml-2 text-muted-foreground">≈ {formatUsd(usdValue)}</span>
            )}
          </SheetDescription>
        </SheetHeader>

        <Tabs defaultValue="info" className="mt-4">
          <TabsList className={`grid w-full ${mintable ? "grid-cols-5" : "grid-cols-3"}`}>
            <TabsTrigger value="info">Info</TabsTrigger>
            <TabsTrigger value="send">
              <SendIcon className="mr-1 h-3 w-3" /> Send
            </TabsTrigger>
            <TabsTrigger value="bulk">
              <Users className="mr-1 h-3 w-3" /> Bulk
            </TabsTrigger>
            {mintable && (
              <>
                <TabsTrigger value="mint">
                  <Sparkles className="mr-1 h-3 w-3" /> Mint
                </TabsTrigger>
                <TabsTrigger value="burn">
                  <Flame className="mr-1 h-3 w-3" /> Burn
                </TabsTrigger>
              </>
            )}
          </TabsList>


          <TabsContent value="info" className="space-y-2 pt-4 text-sm">
            <InfoRow k="Name" v={property?.name || "—"} />
            <InfoRow k="Property ID" v={`#${propertyId}`} />
            <InfoRow k="Category" v={property?.category || "—"} />
            <InfoRow k="Subcategory" v={property?.subcategory || "—"} />
            <InfoRow k="Divisible" v={divisible ? "Yes (8 decimals)" : "No"} />
            <InfoRow k="Issuance" v={property?.managedissuance ? "Managed" : "Fixed"} />
            <InfoRow k="Total tokens" v={property?.totaltokens ?? "—"} />
            <InfoRow
              k="Issuer"
              v={
                property?.issuer ? (
                  <a
                    href={TXC_EXPLORER_ADDR(property.issuer)}
                    target="_blank"
                    rel="noreferrer"
                    className="break-all font-mono text-xs text-primary hover:underline"
                  >
                    {property.issuer}
                  </a>
                ) : (
                  "—"
                )
              }
            />
            {property?.url && (
              <InfoRow
                k="URL"
                v={!/^https?:\/\//i.test(property.url.trim()) ? (
                  <span className="break-all text-xs">{property.url}</span>
                ) : (
                  <a
                    href={property.url.trim()}
                    target="_blank"
                    rel="noreferrer"
                    className="break-all text-xs text-primary hover:underline"
                  >
                    {property.url} <ExternalLink className="inline h-3 w-3" />
                  </a>
                )}
              />
            )}
            {property?.data && (
              <InfoRow k="Data" v={<span className="break-all text-xs">{property.data}</span>} />
            )}
          </TabsContent>

          <TabsContent value="send" className="pt-4">
            <ActionForm
              kind="send"
              account={account}
              propertyId={propertyId}
              divisible={divisible}
              onDone={() => {
                onAfterAction?.();
                onOpenChange(false);
              }}
            />
          </TabsContent>

          <TabsContent value="bulk" className="pt-4">
            <BulkTokenSend
              account={account}
              propertyId={propertyId}
              divisible={divisible}
              tokenName={name}
              balanceRaw={balanceRaw}
              onDone={() => onAfterAction?.()}
            />
          </TabsContent>


          {mintable && (
            <>
              <TabsContent value="mint" className="pt-4">
                <ActionForm
                  kind="mint"
                  account={account}
                  propertyId={propertyId}
                  divisible={divisible}
                  onDone={() => {
                    onAfterAction?.();
                    onOpenChange(false);
                  }}
                />
              </TabsContent>
              <TabsContent value="burn" className="pt-4">
                <ActionForm
                  kind="burn"
                  account={account}
                  propertyId={propertyId}
                  divisible={divisible}
                  onDone={() => {
                    onAfterAction?.();
                    onOpenChange(false);
                  }}
                />
              </TabsContent>
            </>
          )}
        </Tabs>
      </SheetContent>
    </Sheet>
  );
}

function InfoRow({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-3 border-b border-border/50 py-1.5">
      <span className="shrink-0 text-xs uppercase tracking-wide text-muted-foreground">{k}</span>
      <span className="min-w-0 text-right">{v}</span>
    </div>
  );
}

function ActionForm({
  kind,
  account,
  propertyId,
  divisible,
  onDone,
}: {
  kind: "send" | "mint" | "burn";
  account: AccountKey;
  propertyId: number;
  divisible: boolean;
  onDone: () => void;
}) {
  const [to, setTo] = useState("");
  const [amount, setAmount] = useState("");
  const [memo, setMemo] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setBusy(true);
    try {
      if (!amount.trim()) throw new Error("Amount required");
      if (kind === "send" && !to.trim()) throw new Error("Recipient required");

      const label =
        kind === "send"
          ? `Send ${amount} tokens of #${propertyId} to ${to}`
          : kind === "mint"
            ? `Mint ${amount} new tokens of #${propertyId}`
            : `Burn ${amount} tokens of #${propertyId}`;
      if (!confirm(`${label}\n\nA TXC dust output + OP_RETURN omni payload will be broadcast.\n\nProceed?`)) {
        setBusy(false);
        return;
      }

      const res =
        kind === "send"
          ? await sendToken({ account, propertyId, divisible, amount, to: to.trim() })
          : kind === "mint"
            ? await mintToken({ account, propertyId, divisible, amount, memo })
            : await burnToken({ account, propertyId, divisible, amount, memo });

      toast.success(
        kind === "send" ? "Token send broadcast" : kind === "mint" ? "Mint broadcast" : "Burn broadcast",
        {
          description: `${res.txid.slice(0, 16)}… · fee ${satsToTxc(res.feeSats)} TXC`,
          action: {
            label: "View",
            onClick: () => window.open(TXC_EXPLORER_TX(res.txid), "_blank"),
          },
        },
      );
      onDone();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : `${kind} failed`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      {kind === "send" && (
        <div className="space-y-1">
          <Label htmlFor="to" className="text-xs">Recipient address</Label>
          <Input
            id="to"
            value={to}
            onChange={(e) => setTo(e.target.value)}
            placeholder="T… (legacy only)"
            className="font-mono text-xs"
          />
          {/^txc1/i.test(to.trim()) && (
            <p className="text-[11px] text-destructive">
              Segwit (txc1…) addresses can&apos;t receive Omni tokens — the transfer would never be
              applied. Ask for a T… address.
            </p>
          )}
        </div>
      )}
      <div className="space-y-1">
        <Label htmlFor="amt" className="text-xs">
          Amount {divisible ? "(up to 8 decimals)" : "(whole units)"}
        </Label>
        <Input
          id="amt"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          placeholder={divisible ? "0.00000000" : "0"}
          inputMode="decimal"
        />
      </div>
      {(kind === "mint" || kind === "burn") && (
        <div className="space-y-1">
          <Label htmlFor="memo" className="text-xs">Memo (optional)</Label>
          <Input
            id="memo"
            value={memo}
            onChange={(e) => setMemo(e.target.value)}
            placeholder="Short note recorded on-chain"
            maxLength={255}
          />
        </div>
      )}
      <Button onClick={submit} disabled={busy} className="w-full">
        {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
        {kind === "send" && <><SendIcon className="mr-2 h-4 w-4" /> Send</>}
        {kind === "mint" && <><Sparkles className="mr-2 h-4 w-4" /> Mint</>}
        {kind === "burn" && <><Flame className="mr-2 h-4 w-4" /> Burn</>}
      </Button>
      <p className="text-[11px] text-muted-foreground">
        Network fee paid in TXC. A small dust output ({satsToTxc(10_000)} TXC) is required for Class-C delivery.
      </p>
    </div>
  );
}
