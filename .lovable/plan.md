## Goal

Bring Omni Layer tokens into the wallet: every account shows its token balances inline with TXC, can send/receive any token, and — for managed tokens the user issued — can mint (grant) and burn (revoke) from the wallet itself. Token *creation* stays in the dedicated creator app.

Mainnet (ecosystem 1) only. All infra is already there: `src/lib/txc/omni.ts` builds the Class‑C payloads, `src/lib/omni.functions.ts` proxies the RPC.

## What you'll see in the wallet

**Per‑account balance list (inline)**
Each account now shows TXC at top, then any tokens it holds underneath, e.g.

```text
Account 1                              $123.45
  TXC               12.34567890
  USDT-O   #31      1,000.00
  TEXAS    #2147    42
  + 3 hidden tokens  ▸
```

A small **filter toggle** at the top of the accounts section flips between:
- **Curated** (default) — TXC + known/allowlisted tokens + tokens you own
- **All** — every token with a non‑zero balance, including unknowns

Curated/allowlist + per‑account hidden list lives in `localStorage` (`txc.token.visibility`), seeded with a built‑in allowlist (TXC native, plus a handful of known property IDs we hardcode — easy to extend later).

**Send sheet** — gets a token picker at top (TXC default). Picking a token rebuilds the tx as Class C: dust → recipient, OP_RETURN omni payload, change → sender. Fee shown in TXC sats. Amount validated against the chosen token's divisibility.

**Receive sheet** — unchanged address QR, but with a "Receiving as: TXC ▾" picker that just changes the displayed label/units (the address is the same). Helps avoid confusion when sharing.

**Token detail sheet** (tap a token row) — balance, property metadata (name/issuer/divisible/managed), recent txs filtered to that property, Send button, and — if the connected account is the issuer of a managed property — **Mint** and **Burn** actions.

**Mint / Burn** — simple forms: amount + optional memo. Builds type 55 / type 56, signs, broadcasts. Confirmation sheet shows new total supply preview.

## Files to add

- `src/lib/txc/tokens.ts` — pure helpers: visibility model, allowlist, format/parse helpers wrapping `formatOmniAmount` / `toOmniUnits`, "is issuer of" check.
- `src/lib/txc/token-send.ts` — builds a Class‑C send tx using existing `buildAndSignWithOutputs` + `buildOmniSimpleSendScript`. Same for mint/burn (`buildOmniGrantScript`, `buildOmniRevokeScript`).
- `src/components/wallet/tokens/TokenList.tsx` — inline rows under an account.
- `src/components/wallet/tokens/TokenDetailSheet.tsx` — detail + Send/Mint/Burn entry points.
- `src/components/wallet/tokens/MintBurnDialog.tsx` — mint/burn form.
- `src/components/wallet/tokens/TokenPicker.tsx` — used inside the Send sheet.
- `src/lib/omni-tokens.functions.ts` — small server‑fn layer that batches `omniGetAllBalances` for many addresses (so a 4‑account wallet doesn't fire 4× RPC roundtrips from the client).

## Files to change

- `src/components/wallet/Wallet.tsx`
  - account row → render `<TokenList account={…} filter={curatedOrAll} />` under TXC.
  - send sheet → wrap amount/recipient with `<TokenPicker>`; if non‑TXC, route through `token-send.ts`.
  - tx history row → if the tx has an Omni payload, badge it with the token name/amount (uses existing `parseOmniScriptHex`).
- `src/components/wallet/SettingsDialog.tsx`
  - new "Tokens" section: edit the curated allowlist (add/remove property IDs), reset to defaults, and a per‑account "hide spam" list.

## Discovery & refresh

- On wallet refresh, for each account: call `omniGetAllBalances(address)`. Cache results in React state alongside the existing TXC balance map.
- Property metadata (name, divisible, issuer, managed) cached by `propertyid` in a module‑level `Map` to avoid re‑fetching `omniGetProperty` on every render.
- "Curated" filter shows: native TXC + property IDs in the built‑in allowlist + properties where `issuer === account.address` (so you always see what you own).

## Visibility model

```ts
// localStorage: txc.token.visibility
{
  allowlist: number[],          // curated property IDs (default: built-in list)
  hiddenPerAccount: Record<string /*addr*/, number[]>,
}
```

Built‑in allowlist starts minimal (TXC native is implicit; we'll add a handful of property IDs you flag as "real" — we can fill these in once you say which ones). Admin/edit UI is in Settings → Tokens.

## Mint/Burn safety

- Only show the buttons when `property.managedissuance === true` AND `property.issuer === account.address`.
- Confirmation step shows: property name, amount, new estimated supply, fee, memo.
- All three (send/mint/burn) reuse the existing password/seed flow — no new auth surface.

## Not in this round

- Token *creation* (stays in the dedicated creator app — wallet links out).
- Multi‑sig / co‑issuer flows.
- Ecosystem 2 (test) — mainnet only.

## How we'll roll it out

1. Plumbing: `tokens.ts`, `token-send.ts`, `omni-tokens.functions.ts`, visibility storage.
2. Read path: `TokenList` inline under each account + curated/all toggle.
3. Token detail sheet + send through token picker.
4. Mint/burn forms gated on issuer/managed.
5. Settings → Tokens admin UI.
6. Tx‑history Omni badge.

Each step ships independently so you can poke at it as it lands.
