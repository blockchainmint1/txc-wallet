// Honest Money ecosystem hub events. Server-only — HME_ECOSYSTEM lives in
// process.env and never reaches the browser.
// Spec: https://honest.money/api (section 3 · Report signups & usage).
import { createServerFn } from "@tanstack/react-start";

const HUB_EVENTS_URL = "https://honest.money/api/public/hub/events";
// Our registered site code at honest.money.
const HME_SERVICE = "txc-wallet";

const ALLOWED_EVENTS = new Set([
  "signup",
  "service_used",
  "purchase",
  "wallet_download",
]);

export interface HubEventResult {
  ok: boolean;
  member_found?: boolean;
  skipped?: string;
}

// Reports an ecosystem event (e.g. wallet_download) with the visitor's
// affiliate ref code so referrers get credit. No sign-in required — the ref
// code alone is enough for honest.money to attribute the event.
export const reportHubEvent = createServerFn({ method: "POST" })
  .inputValidator((data) => {
    const d = data as { event?: unknown; ref?: unknown; metadata?: unknown };
    if (typeof d?.event !== "string" || !ALLOWED_EVENTS.has(d.event)) {
      throw new Error("invalid event");
    }
    const ref =
      typeof d.ref === "string" && /^[a-z0-9_-]{1,64}$/i.test(d.ref)
        ? d.ref
        : undefined;
    const metadata =
      d.metadata && typeof d.metadata === "object" && !Array.isArray(d.metadata)
        ? (d.metadata as Record<string, string>)
        : undefined;
    return { event: d.event, ref, metadata };
  })
  .handler(async ({ data }): Promise<HubEventResult> => {
    const key = process.env.HME_ECOSYSTEM;
    if (!key) return { ok: false, skipped: "no_site_key" };
    try {
      const res = await fetch(HUB_EVENTS_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${key}`,
          "X-HME-Site": HME_SERVICE,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          service: HME_SERVICE,
          event: data.event,
          ...(data.ref ? { ref: data.ref } : {}),
          ...(data.metadata ? { metadata: data.metadata } : {}),
        }),
      });
      if (!res.ok) {
        console.error(`[hme] hub event failed: HTTP ${res.status}`);
        return { ok: false };
      }
      const j = (await res.json()) as { ok?: boolean; member_found?: boolean };
      console.log(
        `[hme] hub event accepted: ${data.event} (member_found: ${j.member_found === true})`,
      );
      return { ok: j.ok === true, member_found: j.member_found === true };
    } catch (e) {
      console.error("[hme] hub event error:", e);
      return { ok: false };
    }
  });
