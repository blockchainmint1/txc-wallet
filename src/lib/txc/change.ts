// Fresh change addresses for pooled HD sends.
//
// Change from a pooled send goes to the next unused internal address
// (m/44'|84'/696969'/0'/1/i) of the seed that funded it, instead of being
// returned to an already-used receive address. The mnemonic is only available
// at unlock, so a small set of unused internal addresses ("lookahead") is
// derived then and kept here in memory. Once one is used, a local high-water
// mark (addresses are not secret) makes every later unlock derive it as a
// normal, visible account so its balance is always shown.

import type { AccountKey, AddressType } from "./wallet";

export const CHANGE_LOOKAHEAD = 5;
const HWM_KEY = "txc-change-hwm-v1";
export const CHANGE_USED_EVENT = "txc:change-used";

const lookahead = new Map<string, AccountKey[]>();
const k = (seedKey: string, type: AddressType) => `${seedKey}|${type}`;

function readHwm(): Record<string, number> {
  if (typeof window === "undefined") return {};
  try {
    const raw = localStorage.getItem(HWM_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

/** Next internal index this wallet has not yet handed out for change. */
export function changeHighWater(seedKey: string, type: AddressType): number {
  const v = readHwm()[k(seedKey, type)];
  return typeof v === "number" && v >= 0 ? Math.floor(v) : 0;
}

export function clearChangeLookahead(): void {
  lookahead.clear();
}

export function registerChangeLookahead(seedKey: string, type: AddressType, accounts: AccountKey[]): void {
  lookahead.set(k(seedKey, type), accounts);
}

/** First lookahead change account at or past the high-water mark, if any. */
export function pickChangeAccount(seedKey: string, type: AddressType): AccountKey | null {
  const hwm = changeHighWater(seedKey, type);
  return (lookahead.get(k(seedKey, type)) ?? []).find((a) => a.index >= hwm) ?? null;
}

/** Record that a change account was used; tells the wallet to show it now. */
export function markChangeUsed(account: AccountKey): void {
  if (!account.seedKey || account.branch !== 1) return;
  const all = readHwm();
  const key = k(account.seedKey, account.type);
  all[key] = Math.max(all[key] ?? 0, account.index + 1);
  try {
    localStorage.setItem(HWM_KEY, JSON.stringify(all));
  } catch {
    /* ignore */
  }
  window.dispatchEvent(new CustomEvent<AccountKey>(CHANGE_USED_EVENT, { detail: account }));
}
