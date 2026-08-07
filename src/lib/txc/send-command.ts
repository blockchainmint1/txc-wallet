// Shared command-mode / BIP21 parser used by both the per-address SendPanel
// (in Wallet.tsx) and the pooled HD send panel (HdGroupPanel.tsx). Kept in
// its own module so both can call into the same parsing rules.

import { txcToSats } from "./units";

export interface RecipientRow { address: string; amount: string }
export interface ParsedRecipient { address: string; amountSats: number }

function parseJsonObject(src: string): ParsedRecipient[] {
  const obj = JSON.parse(src) as Record<string, number | string>;
  return Object.entries(obj).map(([address, amt]) => ({
    address: address.trim(),
    amountSats: txcToSats(String(amt)),
  }));
}

// Extract first balanced {...} block (ignoring braces inside strings).
function extractJsonObject(text: string): string | null {
  const start = text.indexOf("{");
  if (start < 0) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

export function parseSendCommand(text: string): ParsedRecipient[] {
  const trimmed = text.trim();
  if (!trimmed) throw new Error("Empty command");

  // Pure JSON object
  if (trimmed.startsWith("{")) return parseJsonObject(trimmed);

  // Embedded JSON, e.g. `sendmany "" '{...}'` (with or without newlines/quotes)
  const jsonBlock = extractJsonObject(trimmed);
  if (jsonBlock) return parseJsonObject(jsonBlock);

  // Multi-line: each non-empty line = "addr amount"
  if (trimmed.includes("\n")) {
    return trimmed
      .split(/\n+/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((line) => {
        const parts = line.split(/\s+/);
        if (/^(send|sendtoaddress|sendmany)$/i.test(parts[0])) parts.shift();
        if (parts.length < 2) throw new Error(`Bad line: "${line}"`);
        return { address: parts[0], amountSats: txcToSats(parts[1]) };
      });
  }

  // Flat token stream: addr1 amt1 addr2 amt2 ...
  const tokens = trimmed.split(/\s+/);
  if (/^(send|sendtoaddress|sendmany)$/i.test(tokens[0])) tokens.shift();
  if (tokens.length % 2 !== 0) throw new Error("Expected pairs of <address> <amount>");
  const out: ParsedRecipient[] = [];
  for (let i = 0; i < tokens.length; i += 2) {
    out.push({ address: tokens[i], amountSats: txcToSats(tokens[i + 1]) });
  }
  return out;
}

// ---------- token (Omni) variant ----------
// Same grammar as parseSendCommand, but amounts stay human decimal strings
// because token divisibility (not sats) decides the scaling.

function parseTokenJsonObject(src: string): RecipientRow[] {
  const obj = JSON.parse(src) as Record<string, number | string>;
  return Object.entries(obj).map(([address, amt]) => ({
    address: address.trim(),
    amount: String(amt).trim(),
  }));
}

function assertAmount(a: string, line: string): string {
  if (!/^\d+(\.\d+)?$/.test(a)) throw new Error(`Bad amount in "${line}"`);
  return a;
}

/** Parse a bulk token payout list: JSON object, "addr amount" lines, or a flat stream. */
export function parseTokenSendCommand(text: string): RecipientRow[] {
  const trimmed = text.trim();
  if (!trimmed) throw new Error("Empty list");

  if (trimmed.startsWith("{")) return parseTokenJsonObject(trimmed);
  const jsonBlock = extractJsonObject(trimmed);
  if (jsonBlock) return parseTokenJsonObject(jsonBlock);

  if (trimmed.includes("\n")) {
    return trimmed
      .split(/\n+/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((line) => {
        const parts = line.split(/[\s,]+/).filter(Boolean);
        if (/^(send|sendtoaddress|sendmany|omni_send)$/i.test(parts[0])) parts.shift();
        if (parts.length < 2) throw new Error(`Bad line: "${line}"`);
        return { address: parts[0], amount: assertAmount(parts[1], line) };
      });
  }

  const tokens = trimmed.split(/[\s,]+/).filter(Boolean);
  if (/^(send|sendtoaddress|sendmany|omni_send)$/i.test(tokens[0])) tokens.shift();
  if (tokens.length % 2 !== 0) throw new Error("Expected pairs of <address> <amount>");
  const out: RecipientRow[] = [];
  for (let i = 0; i < tokens.length; i += 2) {
    out.push({ address: tokens[i], amount: assertAmount(tokens[i + 1], tokens.slice(i, i + 2).join(" ")) });
  }
  return out;
}
