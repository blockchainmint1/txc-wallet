import { createFileRoute } from "@tanstack/react-router";

// Same-origin proxy for the Esplora/mempool API. The upstream base URL lives
// in the TXC_MEMPOOL secret (server-only); falls back to the public explorer.
// The secret may be given as a bare origin (https://host) or a full API base
// (https://host/api) — normalize to the API base.
function upstreamBase(): string {
  const raw = (process.env.TXC_MEMPOOL || "https://mempool.texitcoin.org").trim();
  const noTrail = raw.replace(/\/+$/, "");
  return noTrail.endsWith("/api") ? noTrail : `${noTrail}/api`;
}

// Keep the proxy from becoming an open relay: only Esplora-style paths.
const ALLOWED_PATH = /^\/(blocks|block|tx|address|scripthash|mempool|v1|block-height|txs)(\/|$)/;

async function proxy(request: Request, path: string): Promise<Response> {
  const clean = `/${path.replace(/^\/+/, "")}`;
  if (!ALLOWED_PATH.test(clean) || clean.includes("..")) {
    return new Response("Forbidden", { status: 403 });
  }
  const url = new URL(request.url);
  const target = `${upstreamBase()}${clean}${url.search}`;

  const init: RequestInit = {
    method: request.method,
    headers: { Accept: request.headers.get("accept") ?? "*/*" },
    signal: AbortSignal.timeout(20_000),
  };
  if (request.method === "POST") {
    init.body = await request.text();
    (init.headers as Record<string, string>)["Content-Type"] =
      request.headers.get("content-type") ?? "text/plain";
  }

  const res = await fetch(target, init);
  const body = await res.text();
  // Never reflect the upstream content-type: a compromised explorer must not be
  // able to serve HTML/script on the wallet's own origin. Only JSON or plain text.
  const upstreamType = (res.headers.get("content-type") || "").toLowerCase();
  const contentType = upstreamType.includes("application/json")
    ? "application/json; charset=utf-8"
    : "text/plain; charset=utf-8";
  return new Response(body, {
    status: res.status,
    headers: {
      "content-type": contentType,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "content-disposition": "inline",
    },
  });
}

export const Route = createFileRoute("/api/esplora/$")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        try {
          return await proxy(request, params._splat ?? "");
        } catch {
          return new Response("Upstream error", { status: 502 });
        }
      },
      POST: async ({ request, params }) => {
        try {
          return await proxy(request, params._splat ?? "");
        } catch {
          return new Response("Upstream error", { status: 502 });
        }
      },
    },
  },
});
