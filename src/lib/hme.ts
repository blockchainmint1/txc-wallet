// Client helpers for the Honest Money ecosystem referral tracking.
// The hm.js snippet (loaded in the root head) stores the ?ref= code in a
// 30-day hm_ref cookie and exposes window.honestMoney.ref().
import { reportHubEvent } from "@/lib/hme.events.functions";

declare global {
  interface Window {
    honestMoney?: { ref?: () => string | undefined };
  }
}

const REPORTED_KEY = "txc-hme-wallet-download-reported";

/** The visitor's affiliate ref code, if they arrived via an honest.money link. */
export function getHmeRef(): string | undefined {
  try {
    const fromSnippet = window.honestMoney?.ref?.();
    if (fromSnippet) return fromSnippet;
  } catch {
    // snippet not loaded yet or blocked — fall through to the cookie
  }
  const m = document.cookie.match(/(?:^|;\s*)hm_ref=([^;]+)/);
  return m ? decodeURIComponent(m[1]) : undefined;
}

function platform(): string {
  try {
    if (
      window.matchMedia("(display-mode: standalone)").matches ||
      (navigator as { standalone?: boolean }).standalone === true
    ) {
      return "installed-app";
    }
  } catch {
    // ignore
  }
  return "web";
}

/**
 * Reports "wallet_download" to the honest.money hub exactly once per device,
 * the first time a wallet is unlocked. Carries the affiliate ref so the
 * referrer gets credit. Fire-and-forget: never blocks the wallet UI.
 */
export function reportWalletDownloadOnce(): void {
  try {
    if (window.localStorage.getItem(REPORTED_KEY)) return;
  } catch {
    return; // no storage — don't report, don't break the wallet
  }
  void reportHubEvent({
    data: {
      event: "wallet_download",
      ref: getHmeRef(),
      metadata: { platform: platform() },
    },
  })
    .then((r) => {
      // Only mark as reported on success so a rejected key doesn't
      // permanently lose the install event — next unlock retries.
      if (r.ok) {
        try {
          window.localStorage.setItem(REPORTED_KEY, "1");
        } catch {
          // ignore
        }
      }
    })
    .catch(() => {
      // Reporting is best-effort; a failed ping must never surface to the user.
    });
}
