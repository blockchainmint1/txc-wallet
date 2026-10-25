import { useState } from "react";
import { ScanLine, X } from "lucide-react";
import { Scanner } from "@/components/wallet/Scanner";

import { Button } from "@/components/ui/button";

/**
 * Small camera-scan toggle. Renders an icon button; when armed it shows the
 * live camera below and fires `onResult` with the raw decoded text once.
 */
export function QrScanButton({
  onResult,
  title = "Scan QR code",
  label,
  className,
}: {
  onResult: (text: string) => void;
  title?: string;
  label?: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);

  return (
    <div className={className}>
      <Button
        type="button"
        variant="outline"
        size={label ? "sm" : "icon"}
        title={title}
        onClick={() => setOpen((o) => !o)}
      >
        {open ? <X className="h-4 w-4" /> : <ScanLine className="h-4 w-4" />}
        {label && <span className="ml-1.5">{open ? "Close scanner" : label}</span>}
      </Button>

      {open && (
        <div className="mt-2 overflow-hidden rounded-md border border-border">
          <Scanner
            onScan={(results) => {
              const text = results[0]?.rawValue?.trim();
              if (!text) return;
              setOpen(false);
              onResult(text);
            }}
            onError={() => setOpen(false)}
            constraints={{ facingMode: "environment" }}
            styles={{ container: { width: "100%" } }}
          />
          <p className="bg-muted/40 px-2 py-1 text-[10px] text-muted-foreground">
            Point the camera at the QR code.
          </p>
        </div>
      )}
    </div>
  );
}
