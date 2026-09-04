const KEY = "txc-wallet-labels-v1";

export function loadLabels(): Record<string, string> {
  if (typeof window === "undefined") return {};
  const raw = localStorage.getItem(KEY);
  if (!raw) return {};
  try {
    return JSON.parse(raw) as Record<string, string>;
  } catch {
    return {};
  }
}

export function saveLabel(address: string, label: string): Record<string, string> {
  const current = loadLabels();
  const next = { ...current, [address]: label.trim() };
  localStorage.setItem(KEY, JSON.stringify(next));
  return next;
}

export function deleteLabel(address: string): Record<string, string> {
  const current = loadLabels();
  const { [address]: _, ...next } = current;
  localStorage.setItem(KEY, JSON.stringify(next));
  return next;
}

// ---------- wallet-level names ----------
// Keyed by seedKey ("primary", "extra:0", …) rather than address, so the
// name covers every address derived from that seed. Browser-local only —
// never written into the encrypted vault.

const NAMES_KEY = "txc-wallet-names-v1";

export function loadWalletNames(): Record<string, string> {
  if (typeof window === "undefined") return {};
  const raw = localStorage.getItem(NAMES_KEY);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "string" && v.trim()) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

export function saveWalletName(seedKey: string, name: string): void {
  if (typeof window === "undefined") return;
  const current = loadWalletNames();
  const trimmed = name.trim();
  if (trimmed) current[seedKey] = trimmed;
  else delete current[seedKey];
  localStorage.setItem(NAMES_KEY, JSON.stringify(current));
}

export function deleteWalletName(seedKey: string): void {
  if (typeof window === "undefined") return;
  const current = loadWalletNames();
  delete current[seedKey];
  localStorage.setItem(NAMES_KEY, JSON.stringify(current));
}
