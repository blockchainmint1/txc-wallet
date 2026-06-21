// Shared command-mode / BIP21 parser used by both the per-address SendPanel
// (in Wallet.tsx) and the pooled HD send panel (HdGroupPanel.tsx). Kept in
// its own module so both can call into the same parsing rules.

import { txcToSats } from "./units";

export interface RecipientRow { address: string; amount: string }
export interface ParsedRecipient { address: string; amountSats: number }

export function parseSendCommand(text: string): ParsedRecipient[] {
  const trimmed = text.trim();
  if (!trimmed) throw new Error("Empty command");

  // JSON object: { "addr": amount, ... }
  if (trimmed.startsWith("{")) {
    const obj = JSON.parse(trimmed) as Record<string, number | string>;
    return Object.entries(obj).map(([address, amt]) => ({
      address: address.trim(),
      amountSats: txcToSats(String(amt)),
    }));
  }

  const tokens = trimmed.split(/\s+/);
  if (/^(send|sendtoaddress|sendmany)$/i.test(tokens[0])) tokens.shift();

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
  if (tokens.length % 2 !== 0) throw new Error("Expected pairs of <address> <amount>");
  const out: ParsedRecipient[] = [];
  for (let i = 0; i < tokens.length; i += 2) {
    out.push({ address: tokens[i], amountSats: txcToSats(tokens[i + 1]) });
  }
  return out;
}
