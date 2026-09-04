// Watch-only addresses. Local-only (localStorage), outside the encrypted vault:
// there is no private key here, so no password is ever needed to add or remove
// one. Watch-only balances are shown separately and are never spendable.
import { useEffect, useState } from "react";

const KEY = "txc-wallet-watch-v1";
const EVENT = "txc:watch-changed";

export interface WatchAddress {
  address: string;
  label: string;
  /** Cold Storage Coins 6-character Asset ID, when it came from a coin. */
  assetId?: string;
  /** Free-form provenance note, e.g. "Cold Storage Coin · 1 oz". */
  source?: string;
  createdAt: number;
}

function read(): WatchAddress[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw) as unknown;
    if (!Array.isArray(arr)) return [];
    return (arr as WatchAddress[]).filter(
      (w) => w && typeof w.address === "string" && w.address.length > 0,
    );
  } catch {
    return [];
  }
}

function write(list: WatchAddress[]): void {
  if (typeof window === "undefined") return;
  localStorage.setItem(KEY, JSON.stringify(list));
  window.dispatchEvent(new Event(EVENT));
}

export function listWatchAddresses(): WatchAddress[] {
  return read().sort((a, b) => a.createdAt - b.createdAt);
}

export function addWatchAddress(entry: Omit<WatchAddress, "createdAt">): void {
  const list = read();
  const addr = entry.address.trim();
  if (list.some((w) => w.address.toLowerCase() === addr.toLowerCase())) {
    throw new Error("That address is already on your watch list");
  }
  list.push({ ...entry, address: addr, label: entry.label.trim() || addr.slice(0, 10), createdAt: Date.now() });
  write(list);
}

export function updateWatchAddress(address: string, patch: Partial<WatchAddress>): void {
  write(read().map((w) => (w.address === address ? { ...w, ...patch, address: w.address } : w)));
}

export function removeWatchAddress(address: string): void {
  write(read().filter((w) => w.address !== address));
}

export function useWatchAddresses(): WatchAddress[] {
  const [list, setList] = useState<WatchAddress[]>([]);
  useEffect(() => {
    const sync = () => setList(listWatchAddresses());
    sync();
    window.addEventListener(EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);
  return list;
}
