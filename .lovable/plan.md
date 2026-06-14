## Goal

Close out the remaining items from the Tokens plan: token sends from the main Send sheet, richer history rows, a labeled Receive sheet, and a small perf win on balance fetching. Curated allowlist stays empty (seed later).

## What changes in the UI

**Main Send sheet** gets a token picker at the top — TXC by default, plus every token visible for that account (curated + owned). Picking a non-TXC token re-renders the form against that token's divisibility and routes the broadcast through `token-send.ts` instead of the native TXC path. The recipient field validates the same way (TXC address); the fee is still shown in TXC sats.

**History rows** that carry an Omni payload now show the token name and amount instead of a generic "Token" badge, e.g. `Sent 5 CryptoPOP` / `Received 100 USDT-O`. Falls back to `Token #<id>` when the property metadata isn't cached yet.

**Receive sheet** gets a small `Receiving as: TXC ▾` picker. The address and QR don't change — it's a label/units affordance for the person sharing it. Picking a token just updates the helper copy and units.

**Settings → Tokens** is unchanged (allowlist editor already shipped). Default allowlist stays `[]`; you can add IDs from there.

## Behind the scenes

- New server fn `omniGetAllBalancesBatch({ addresses })` in `src/lib/omni-tokens.functions.ts` — loops `omni_getallbalancesforaddress` server-side and returns `Record<address, OmniBalanceRow[]>`. The wallet calls this once per refresh instead of N times.
- History enrichment uses `parseOmniScriptHex` (already in `src/lib/txc/omni.ts`) on each tx's OP_RETURN; resolves property metadata via the existing `lookupProperty` cache. New rows trigger a metadata fetch in the background; the badge upgrades on the next render.

## Files

**New**
- `src/lib/omni-tokens.functions.ts` — batched balances server fn.
- `src/components/wallet/tokens/TokenPicker.tsx` — popover/select listing TXC + visible tokens for the active account.

**Edited**
- `src/components/wallet/Wallet.tsx`
  - Send sheet: wrap amount/recipient with `<TokenPicker>`; route through `sendToken(...)` when non-TXC.
  - Receive sheet: `Receiving as: <TokenPicker>` label-only variant.
  - History: replace the static "Token" badge with decoded `<name> <amount>` plus direction.
  - Balance fetch: swap N×`omniGetAllBalances` for one `omniGetAllBalancesBatch`.

## Out of scope (still)

- Token creation (creator app keeps that).
- Mint/burn from main Send (still lives in token detail — it's issuer-only and benefits from the dedicated context).
- Seeded default allowlist (you'll add IDs via Settings when ready).

## Rollout

1. Batched balances fn + wire into refresh.
2. TokenPicker + main Send routing.
3. History row decode + name/amount badge.
4. Receive sheet label picker.

Each step is independently testable, in that order.
