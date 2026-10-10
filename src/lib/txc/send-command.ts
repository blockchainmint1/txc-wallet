// Shared command-mode / list parser used by the per-address SendPanel
// (in Wallet.tsx), the pooled HD send panel (HdGroupPanel.tsx) and the bulk
// token sender (BulkTokenSend.tsx). Kept in its own module so every send path
// follows the same parsing rules.
//
// Accepted formats (all auto-detected):
//   • JSON object:        {"T…": 250, "T…": 1250.5}  — also inside a command
//   • One per line:       T… 250   /   T…,250   /   "T…",250
//   • Flat stream:        T… 250 T… 1250.5   /   T…,250,T…,1250.5
//   • CSV from a sheet:   a leading "address,value" header row is ignored
//
// Separators are spaces, commas or semicolons; quotes are stripped; leading RPC
// words (send / sendtoaddress / sendmany / omni_send…) are ignored. A line with
// no digits at all (a header or a note) is skipped. A line with anything other
// than exactly address + amount is rejected loudly rather than silently
// dropping a payout.

import { txcToSats } from "./units";

export interface RecipientRow { address: string; amount: string }
export interface ParsedRecipient { address: string; amountSats: number }

/** Spaces, commas and semicolons all separate fields. */
const SEP = /[\s,;]+/;
/** RPC verbs people paste straight from the daemon. */
const CMD_WORD = /^(send|sendtoaddress|sendmany|sendtomany|sendmanyto|omni_send|omni-sendtomany|omni_sendtomany)$/i;
/** A plain decimal amount: 250, 250.5, 0.00000001. */
const AMOUNT = /^\d+(\.\d+)?$/;

/** Normalise one pasted row into fields (quotes dropped, RPC verb removed). */
function fieldsOf(line: string): string[] {
  const cleaned = line.replace(/["']/g, " ").trim();
  if (!cleaned) return [];
  const parts = cleaned.split(SEP).filter(Boolean);
  if (parts.length > 0 && CMD_WORD.test(parts[0])) parts.shift();
  return parts;
}

/** Header rows ("address,value") and notes carry no amount — skip them. */
function isHeaderish(fields: string[]): boolean {
  return !fields.some((f) => /\d/.test(f));
}

function rowsFromLines(text: string): RecipientRow[] {
  const out: RecipientRow[] = [];
  for (const raw of text.split(/\n+/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || line.startsWith("//")) continue;
    const fields = fieldsOf(line);
    if (fields.length === 0 || isHeaderish(fields)) continue;
    if (fields.length !== 2) {
      throw new Error(
        `Use address + amount per line — "${line}" has ${fields.length} value${fields.length === 1 ? "" : "s"}.`,
      );
    }
    out.push({ address: fields[0], amount: fields[1] });
  }
  return out;
}

function rowsFromFlat(text: string): RecipientRow[] {
  const fields = fieldsOf(text);
  if (fields.length % 2 !== 0) throw new Error("Expected pairs of <address> <amount>");
  const out: RecipientRow[] = [];
  for (let i = 0; i < fields.length; i += 2) {
    out.push({ address: fields[i], amount: fields[i + 1] });
  }
  return out;
}

function parseRows(text: string): RecipientRow[] {
  return text.includes("\n") ? rowsFromLines(text) : rowsFromFlat(text);
}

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

/** Parse a TXC payout list into satoshi amounts. */
export function parseSendCommand(text: string): ParsedRecipient[] {
  const trimmed = text.trim();
  if (!trimmed) throw new Error("Empty command");

  // Pure JSON object
  if (trimmed.startsWith("{")) return parseJsonObject(trimmed);

  // Embedded JSON, e.g. `sendmany "" '{...}'` (with or without newlines/quotes)
  const jsonBlock = extractJsonObject(trimmed);
  if (jsonBlock) return parseJsonObject(jsonBlock);

  return parseRows(trimmed).map((r) => {
    if (!AMOUNT.test(r.amount)) throw new Error(`Bad amount: "${r.amount}"`);
    return { address: r.address, amountSats: txcToSats(r.amount) };
  });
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

/** Parse a bulk token payout list: JSON object, "addr amount" lines, or a flat stream. */
export function parseTokenSendCommand(text: string): RecipientRow[] {
  const trimmed = text.trim();
  if (!trimmed) throw new Error("Empty list");

  if (trimmed.startsWith("{")) return parseTokenJsonObject(trimmed);
  const jsonBlock = extractJsonObject(trimmed);
  if (jsonBlock) return parseTokenJsonObject(jsonBlock);

  return parseRows(trimmed).map((r) => {
    if (!AMOUNT.test(r.amount)) throw new Error(`Bad amount: "${r.amount}"`);
    return r;
  });
}
