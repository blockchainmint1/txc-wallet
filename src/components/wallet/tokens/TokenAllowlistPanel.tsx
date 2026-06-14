// Settings → Tokens panel. Edits the curated allowlist (property IDs that
// always appear in Curated mode, even for accounts that don't hold them
// yet). Persists to localStorage via the shared visibility model.
import { useEffect, useState } from "react";
import { Plus, Trash2, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import {
  loadVisibility,
  saveVisibility,
  addToAllowlist,
  removeFromAllowlist,
  getProperty,
  lookupProperty,
  tokenLabel,
  BUILTIN_ALLOWLIST,
  type TokenVisibility,
} from "@/lib/txc/tokens";
import type { OmniProperty } from "@/lib/omni.functions";

export function TokenAllowlistPanel() {
  const [vis, setVis] = useState<TokenVisibility>(() => loadVisibility());
  const [meta, setMeta] = useState<Record<number, OmniProperty | null>>({});
  const [pid, setPid] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const entries = await Promise.all(
        vis.allowlist.map(async (id) => [id, await getProperty(id)] as const),
      );
      if (cancelled) return;
      setMeta(Object.fromEntries(entries));
    })();
    return () => { cancelled = true; };
  }, [vis.allowlist]);

  const persist = (next: TokenVisibility) => {
    setVis(next);
    saveVisibility(next);
  };

  const add = async () => {
    const n = Number(pid.trim());
    if (!Number.isInteger(n) || n <= 0) {
      toast.error("Enter a positive property ID");
      return;
    }
    if (vis.allowlist.includes(n)) {
      toast.message("Already in allowlist");
      return;
    }
    setBusy(true);
    try {
      const { property, error } = await lookupProperty(n);
      if (!property) {
        toast.error(
          error
            ? `Couldn't load property #${n}: ${error}`
            : `Property #${n} not found on the network`,
        );
        return;
      }
      persist(addToAllowlist(vis, n));
      setPid("");
      toast.success(`Added ${tokenLabel(property, n)} to Curated`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        Curated mode shows these tokens for every account, even when the balance is zero. Tokens
        you issue yourself always show up automatically.
      </p>

      <div className="space-y-1">
        <Label htmlFor="add-pid" className="text-xs">Add by property ID</Label>
        <div className="flex gap-2">
          <Input
            id="add-pid"
            value={pid}
            onChange={(e) => setPid(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && !busy && add()}
            placeholder="e.g. 31"
            inputMode="numeric"
            className="font-mono"
          />
          <Button onClick={add} disabled={busy || !pid.trim()}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
          </Button>
        </div>
      </div>

      <div className="space-y-1">
        <Label className="text-xs">Curated list ({vis.allowlist.length})</Label>
        {vis.allowlist.length === 0 ? (
          <div className="rounded-md border border-dashed border-border px-3 py-6 text-center text-xs text-muted-foreground">
            No curated tokens yet. Add a property ID above.
          </div>
        ) : (
          <div className="space-y-1">
            {vis.allowlist.map((id) => {
              const prop = meta[id];
              const builtin = BUILTIN_ALLOWLIST.includes(id);
              return (
                <div
                  key={id}
                  className="flex items-center justify-between gap-2 rounded-md border border-border px-3 py-2 text-sm"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate font-medium">{tokenLabel(prop ?? null, id)}</span>
                      <span className="shrink-0 text-[10px] text-muted-foreground">#{id}</span>
                      {builtin && (
                        <Badge variant="outline" className="h-4 border-primary/40 px-1 text-[9px] text-primary">
                          default
                        </Badge>
                      )}
                    </div>
                    {prop?.issuer && (
                      <div className="truncate font-mono text-[10px] text-muted-foreground">
                        by {prop.issuer.slice(0, 12)}…
                      </div>
                    )}
                  </div>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 w-7 shrink-0 p-0"
                    title="Remove from curated"
                    onClick={() => {
                      persist(removeFromAllowlist(vis, id));
                      toast.success(`Removed #${id} from Curated`);
                    }}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <p className="text-[11px] text-muted-foreground">
        Stored locally in this browser. Per-account hides (the eye icon next to each token) are
        managed inline on the wallet view.
      </p>
    </div>
  );
}
