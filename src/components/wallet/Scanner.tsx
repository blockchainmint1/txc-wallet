import { Scanner as CameraScanner } from "@yudiel/react-qr-scanner";
import type { ComponentProps } from "react";
import { prepareZXingModule } from "barcode-detector/ponyfill";
import readerUrl from "zxing-wasm/reader/zxing_reader.wasm?url";

// Configure the same reader used by barcode-detector before any camera mounts.
// Vite emits this pinned binary on our origin; never fetch decoder code from a CDN.
prepareZXingModule({
  overrides: {
    locateFile: (path: string, prefix: string) => path.endsWith(".wasm") ? readerUrl : prefix + path,
  },
  fireImmediately: false,
});

export function Scanner(props: ComponentProps<typeof CameraScanner>) {
  return <CameraScanner formats={["qr_code"]} sound={false} {...props} />;
}