## Goal

Two related features:

1. **HD Account view** — one row per seed that shows the combined balance and tx history across every address the seed has ever touched (`m/44'/coin'/0'/{0,1}/i` for legacy, `m/84'/...` for SegWit). Sends pick UTXOs from any of them; change goes back to the seed.
2. **Auto-rotating receive** — the Receive screen for an HD account always hands out the next unused external address (`/0/i`); transaction change goes to the next unused internal address (`/1/i`). Old addresses stay watched forever.

The existing "Legacy 1 / SegWit 2 / …" per-index account rows stay as-is for users who want manual control. The HD Account is an additional, opt-in view on top.

## How it works

### Gap-limit discovery (BIP44)

For each seed + script type, walk indices on both branches. Stop after **20 consecutive empty addresses** on a branch (BIP44 standard). An address is "used" if `esplora.addressInfo(a).chain_stats.tx_count + mempool_stats.tx_count > 0`.

Persist the discovered high-water mark per seed/type/branch so we don't re-scan from zero each app load — only scan from `last_known_index` forward on refresh, then rescan if the explorer reports activity past it.

### Receive rotation

"Next receive address" = lowest `/0/i` with `tx_count == 0`. When the user copies/shows it, mark it as **issued** (local-only) so a second open of the Receive screen hands out the next one even before activity is on-chain. If they want the previous one back, show a "previous addresses" list.

### Change address

`buildAndSign` change today goes to `account.address` (the spender). For HD-account sends we add a new builder path that:
- Pools UTXOs from all discovered addresses on the seed
- Picks inputs greedily (largest-first) to cover `target + fee`
- Sends change to next unused `/1/i`
- Signs each input with the per-address derived key

### UI

- New "HD Wallet" card at the top of the wallet list per seed, showing aggregated balance + a "Show addresses" expand for transparency.
- Receive sheet for the HD wallet shows the rotating address + a "previous" disclosure.
- Send sheet for the HD wallet uses the aggregated UTXO pool transparently.
- Tx list merges and sorts txs across all discovered addresses (dedupe by txid).
- Existing per-address account rows remain — power users can still send from one specific index.

### Omni token sends

Token sends require **one specific signing address as the sender** (Omni Layer convention: the funder of the simple send is the sender of the tokens). For HD-account token sends we pick the address holding the relevant token balance; if a token is spread across multiple addresses, we either (a) consolidate first or (b) send from the largest holder. I'll implement (b) with a clear warning when consolidation is needed — consolidation can be a follow-up.

## Files I expect to touch

- `src/lib/txc/wallet.ts` — add `deriveHdAddress(mnemonic, branch, index, type)`, `discoverHdAddresses(mnemonic, type, esplora)`, change-aware `buildAndSignFromHd(...)`.
- `src/lib/txc/esplora.ts` — small helper `addressActivityCount(a)` (uses existing `addressInfo`).
- `src/lib/txc/storage.ts` — extend `SeedEntry` with `hd: { legacy: { external: number; internal: number; issuedExternal: number }, segwit: {...} }`.
- `src/lib/txc/token-send.ts` — accept a UTXO pool + change address override.
- `src/components/wallet/Wallet.tsx` — new HD wallet card, rotating Receive sheet, aggregated balance/tx hooks, send path that uses the pool.
- `src/lib/txc/log.ts` — debug logging for the discovery scan.

No backend / migration changes — this is all client-side (local vault + explorer reads).

## Rollout

I'll build it in this order so you can test as we go:

1. **Discovery + read-only aggregated view** — gap-limit scan, HD wallet card with combined balance and merged tx list. (No sends yet — your xpub view in any third-party wallet will start lighting up correctly once we issue new addresses, but step 1 alone fixes the "I don't see my other addresses" problem inside the app.)
2. **Auto-rotating Receive** — next-unused external address, "previous addresses" disclosure, issued-but-unused tracking.
3. **HD send path** — pooled UTXO selection, change to next-unused internal, multi-key signing. Token sends use the largest-holder address with a warning when split.

Each phase is a working commit you can poke at before moving on.

## Tradeoffs / things I'm assuming

- **20-address gap limit** is the BIP44 default. Larger = slower scans, smaller = risk of missing legitimately-used addresses. I'll make it configurable in code but not in UI.
- **Privacy vs UX:** rotating addresses helps privacy. Some users hate that "my address changed." I'll keep a "Pin current address" toggle so power users can disable rotation per HD wallet.
- **Imported WIFs** (single private keys) can't participate — they have no seed to derive from. They stay as standalone account rows.
- **Coinbase/mining payouts to a fixed address:** if you mine to one address, rotation doesn't apply to that flow. The miner pool needs the address you gave it — auto-rotation only affects new manual receive requests.

If any of those tradeoffs are wrong for your use, tell me before I start step 1.
