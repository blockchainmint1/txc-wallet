import { describe, expect, it } from "vitest";
import { parseExactPath } from "./derivation-path";
import { browseDerivationPath, deriveAccount, deriveHdAddressAtBase } from "./wallet";

const mnemonic = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";

describe("exact derivation-path browsing", () => {
  it("normalizes hardened suffixes without changing the requested index", () => {
    expect(parseExactPath(" m/44h/696969H/0'/1/27 ")).toEqual({ path: "m/44'/696969'/0'/1/27", parent: "m/44'/696969'/0'/1", index: 27, hardened: false });
  });
  it("rejects wildcards, partial paths and BIP32 index overflow", () => {
    for (const path of ["m", "m/44'/", "m/44'/*", "m/-1", "m/2147483648", "m/1e3", "m/1.5"]) expect(() => parseExactPath(path)).toThrow();
  });
  it("matches the existing native address and returns no signing capability", async () => {
    const result = await browseDerivationPath(mnemonic, "m/44'/696969'/0'/0/0", "legacy");
    expect(result.address).toBe((await deriveAccount(mnemonic, 0)).address);
    expect(Object.keys(result).sort()).toEqual(["address", "at", "index", "path"]);
    expect(result.at?.(1).address).toBe((await deriveAccount(mnemonic, 1)).address);
  });
  it("honors a foreign account, change branch, and exact SegWit index", async () => {
    const result = await browseDerivationPath(mnemonic, "m/84'/0'/3'/1/27", "segwit");
    expect(result.address).toBe(await deriveHdAddressAtBase(mnemonic, "m/84'/0'/3'", "segwit", 1, 27));
    expect(result.at?.(28).address).toBe(await deriveHdAddressAtBase(mnemonic, "m/84'/0'/3'", "segwit", 1, 28));
    expect(() => result.at?.(-1)).toThrow();
    expect(() => result.at?.(2147483648)).toThrow();
  });
  it("does not retain sibling derivation for a hardened final index", async () => {
    const result = await browseDerivationPath(mnemonic, "m/44'/696969'/0'/0/7'", "legacy");
    expect(result.at).toBeUndefined();
    expect(result.path).toBe("m/44'/696969'/0'/0/7'");
  });
});