import { useEffect, useRef, useState, type ComponentProps, type ComponentType } from "react";
import type { Scanner as CameraScanner } from "@yudiel/react-qr-scanner";
import { toast } from "sonner";

type ScannerProps = ComponentProps<typeof CameraScanner>;
let readerPromise: Promise<ComponentType<ScannerProps>> | undefined;

function loadReader() {
  readerPromise ??= (async () => {
    const { prepareZXingModule } = await import("barcode-detector/ponyfill");
    await prepareZXingModule({
      overrides: {
        locateFile: (path: string, prefix: string) => path.endsWith(".wasm")
          ? "/wasm/zxing-reader-3.0.3.wasm"
          : prefix + path,
      },
      fireImmediately: true,
    });
    return (await import("@yudiel/react-qr-scanner")).Scanner;
  })().catch((error: unknown) => {
    readerPromise = undefined;
    throw error;
  });
  return readerPromise;
}

export function Scanner(props: ScannerProps) {
  const [Reader, setReader] = useState<ComponentType<ScannerProps> | null>(null);
  const [error, setError] = useState("");
  const onErrorRef = useRef(props.onError);
  useEffect(() => { onErrorRef.current = props.onError; }, [props.onError]);
  useEffect(() => {
    let cancelled = false;
    loadReader().then((reader) => {
      if (!cancelled) setReader(() => reader);
    }).catch((cause: unknown) => {
      if (!cancelled) {
        const message = "Couldn't load the QR reader. Close and reopen the scanner to retry.";
        setError(message);
        onErrorRef.current?.({ kind: "unknown", message, cause });
      }
    });
    return () => { cancelled = true; };
  }, []);

  if (!Reader) return (
    <div className="flex aspect-square items-center justify-center bg-muted p-4 text-sm text-muted-foreground" role="status">
      {error || "Starting QR reader…"}
    </div>
  );
  return <Reader {...props} formats={["qr_code"]} sound={false} onError={(failure) => {
    const cameraKinds = ["permission-denied", "no-camera", "in-use", "overconstrained", "insecure-context", "security"];
    const message = cameraKinds.includes(failure.kind)
      ? `Camera unavailable: ${failure.message}. Check camera access for this site, then reopen the scanner.`
      : `QR reader stopped: ${failure.message}. Close and reopen the scanner to retry.`;
    toast.error(message);
    props.onError?.(failure);
  }} />;
}