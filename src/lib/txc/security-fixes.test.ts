const store = new Map<string, string>();
(globalThis as any).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), clear: () => store.clear() };
(globalThis as any).window = globalThis;
(globalThis as any).dispatchEvent ??= () => true;
(globalThis as any).CustomEvent ??= class extends Event { detail: unknown; constructor(t: string, o?: { detail?: unknown }) { super(t); this.detail = o?.detail; } };
import { describe, it, expect, beforeEach } from "vitest";
import { canonicalMnemonic } from "./wallet";
import { pickChangeAccount, registerChangeLookahead, markChangeUsed, clearChangeLookahead } from "./change";
import type { AccountKey } from "./wallet";

const acct = (index: number): AccountKey => ({
  index, label: `c${index}`, address: `addr${index}`, type: "legacy",
  publicKey: new Uint8Array(), getSigner: async () => { throw new Error("x"); },
  seedKey: "primary", branch: 1,
});

describe("recovery phrase cleanup", () => {
  it("lowercases and collapses spacing and line breaks", () => {
    expect(canonicalMnemonic("  Abandon  abandon\nABOUT ")).toBe("abandon abandon about");
  });
});

describe("fresh change address", () => {
  beforeEach(() => { localStorage.clear(); clearChangeLookahead(); });
  it("hands out the next unused change address after one is used", () => {
    registerChangeLookahead("primary", "legacy", [acct(0), acct(1)]);
    expect(pickChangeAccount("primary", "legacy")?.index).toBe(0);
    markChangeUsed(acct(0));
    expect(pickChangeAccount("primary", "legacy")?.index).toBe(1);
  });
});

describe("old-style coin amounts", () => {
  it("refuses a coin whose reported amount differs from the blockchain record", async () => {
    const { checkedParent } = await import("./wallet");
    const bitcoin = await import("bitcoinjs-lib");
    const parent = new bitcoin.Transaction();
    parent.addInput(new Uint8Array(32).fill(7), 0);
    parent.addOutput(new Uint8Array([0x6a]), 5_000_000n);
    const txid = parent.getId();
    expect(() => checkedParent(bitcoin, parent.toHex(), { txid, vout: 0, value: 100_000 })).toThrow(/does not match/);
    expect(() => checkedParent(bitcoin, parent.toHex(), { txid, vout: 3, value: 5_000_000 })).toThrow(/does not match/);
    expect(checkedParent(bitcoin, parent.toHex(), { txid, vout: 0, value: 5_000_000 }).length).toBeGreaterThan(10);
  });
});
