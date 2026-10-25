import { useEffect, useState } from "react";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

type PromptChoice = { outcome: "accepted" | "dismissed" };

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<PromptChoice>;
}

const DISMISS_KEY = "txc-wallet-install-dismissed";

/** True when the page is already running as an installed app. */
function isStandalone(): boolean {
  if (typeof window === "undefined") return true;
  const mode = (value: string) => window.matchMedia?.(`(display-mode: ${value})`).matches === true;
  const iosStandalone = (window.navigator as { standalone?: boolean }).standalone === true;
  return mode("standalone") || mode("minimal-ui") || mode("fullscreen") || iosStandalone;
}

/** iOS Safari never fires the install prompt, so it needs the manual steps. */
function isIos(): boolean {
  if (typeof window === "undefined") return false;
  const ua = window.navigator.userAgent;
  return (
    /iphone|ipad|ipod/i.test(ua) ||
    (window.navigator.platform === "MacIntel" && window.navigator.maxTouchPoints > 1)
  );
}

function readDismissed(): boolean {
  try {
    return !!window.localStorage.getItem(DISMISS_KEY);
  } catch {
    return false;
  }
}

export function InstallButton() {
  const [deferred, setDeferred] = useState<BeforeInstallPromptEvent | null>(null);
  const [installed, setInstalled] = useState(true);
  const [showSteps, setShowSteps] = useState(false);

  useEffect(() => {
    if (isStandalone()) return;
    setInstalled(false);

    const onPrompt = (event: Event) => {
      event.preventDefault();
      setDeferred(event as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setInstalled(true);
      setDeferred(null);
    };

    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);

    if (isIos() && !readDismissed()) setShowSteps(true);

    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  if (installed) return null;

  const install = async () => {
    if (!deferred) {
      setShowSteps(true);
      return;
    }
    await deferred.prompt();
    const choice = await deferred.userChoice;
    if (choice.outcome === "accepted") setInstalled(true);
    setDeferred(null);
  };

  const dismiss = () => {
    setShowSteps(false);
    try {
      window.localStorage.setItem(DISMISS_KEY, "1");
    } catch {
      /* storage blocked — the hint just comes back next visit */
    }
  };

  return (
    <>
      <Button variant="outline" size="sm" onClick={install} title="Add this wallet to your home screen">
        <Download className="mr-2 h-4 w-4" />
        {deferred ? "Install" : "How to install"}
      </Button>

      <Dialog open={showSteps} onOpenChange={setShowSteps}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Add TEXITcoin to your home screen</DialogTitle>
            <DialogDescription>
              The wallet then opens full-screen like a regular app, with its own icon. Your keys
              still stay on this device.
            </DialogDescription>
          </DialogHeader>

          <ol className="list-decimal space-y-2 pl-5 text-sm text-foreground">
            <li>
              Open your browser&apos;s menu — the <span className="font-semibold">⋮</span> on
              Android and desktop, the <span className="font-semibold">Share</span> button on
              iPhone.
            </li>
            <li>
              Choose <span className="font-semibold">Install app</span> or{" "}
              <span className="font-semibold">Add to Home Screen</span>.
            </li>
            <li>Confirm, then open the wallet from the new icon.</li>
          </ol>

          <p className="rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
            Heads up: the installed app keeps its own copy of wallet data, separate from the
            browser. You&apos;ll need to import your recovery words into it once.
          </p>

          <Button variant="secondary" size="sm" className="mt-1 self-end" onClick={dismiss}>
            Got it
          </Button>
        </DialogContent>
      </Dialog>
    </>
  );
}
