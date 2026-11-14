export interface ExactPath {
  path: string;
  parent: string;
  index: number;
  hardened: boolean;
}

/** Strict BIP32 syntax; never accept wildcards, partial paths, or overflowing indices. */
export function parseExactPath(value: string): ExactPath {
  const text = value.trim().replace(/[hH]/g, "'");
  if (!/^m(?:\/\d+'?){1,255}$/.test(text)) {
    throw new Error("Enter a full path, such as m/44'/696969'/0'/0/0.");
  }
  const parts = text.slice(2).split("/").map((part) => {
    const hardened = part.endsWith("'");
    const index = Number(hardened ? part.slice(0, -1) : part);
    if (!Number.isSafeInteger(index) || index < 0 || index > 2147483647) {
      throw new Error("Each path number must be between 0 and 2147483647.");
    }
    return { index, hardened };
  });
  const last = parts.at(-1);
  if (!last) throw new Error("Enter a complete address path.");
  const normalized = parts.map((p) => `${p.index}${p.hardened ? "'" : ""}`);
  return {
    path: `m/${normalized.join("/")}`,
    parent: normalized.length > 1 ? `m/${normalized.slice(0, -1).join("/")}` : "m",
    ...last,
  };
}

export interface PublicPathBrowser {
  path: string;
  address: string;
  index: number;
  /** Only public derivation material is captured; hardened siblings require another password check. */
  at?: (index: number) => { path: string; address: string };
}