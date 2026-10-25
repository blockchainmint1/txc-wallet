<div align="center">

<img src="public/favicon.png" alt="TEXITcoin" width="120" />

# TEXITcoin Wallet

**Non-custodial. Browser-only. Your keys never leave this device.**

[![Status](https://img.shields.io/badge/status-beta-1c236b?style=flat-square)](#known-limitations)
[![Custody](https://img.shields.io/badge/custody-self--hosted-2f8f5b?style=flat-square)](#security)
[![Platform](https://img.shields.io/badge/platform-web%20%7C%20PWA-5b6b8c?style=flat-square)](#install-it-as-an-app)
[![Chain](https://img.shields.io/badge/chain-TEXITcoin%20(TXC)-d9822b?style=flat-square)](https://texitcoin.org)
[![Omni](https://img.shields.io/badge/tokens-Omni%20Layer%20%2F%20TSD-8a5cc9?style=flat-square)](#tokens)

[Live app](https://wallet.texitcoin.org) · [Build docs](https://texitcoin.org/build) · [Ecosystem](https://honest.money) · [Manifesto](https://wallet.texitcoin.org/manifesto)

</div>

---

A wallet for the [TEXITcoin](https://texitcoin.org) blockchain that runs entirely in
your browser. Create a wallet, import an old one, hold and send both the native coin
and Omni Layer tokens (including TSD), and — for the cautious — sign payments on an
offline device over QR codes. No accounts, no sign-in, no analytics, no server that
ever sees your keys.

![The unlocked wallet showing balance, tokens and a receive address](docs/screenshot-receive.png)

---

## Highlights

| | |
|---|---|
| **Your keys, your device** | The wallet is encrypted with your password and stored in your browser. Nothing key-related is uploaded, ever. |
| **Two address types** | Legacy `T…` (BIP44) and native SegWit `txc1q…` (BIP84), derived from one recovery phrase, in any number of groups. |
| **Omni Layer tokens** | Balances, sends and a curated allowlist — TSD (token #39) is priced at its $1.00 peg out of the box. |
| **Bulk payouts** | Send to up to 7 recipients in one transaction, and chain batches back to back for larger lists — with every transaction ID listed and copyable. |
| **Offline (Vault) signing** | Pair an air-gapped HME Vault, sign by scanning QR codes, and broadcast from the online machine. Works for single payments and bulk token payouts. |
| **Installs like an app** | Add to home screen on iPhone, Android or desktop — full-screen, with its own icon. |

---

## Features

### Keys & wallets
- **Create** a new 12-word recovery phrase (BIP39), with a confirm-your-words step before it lets you in.
- **Import** a recovery phrase, a single WIF private key, or **restore** an encrypted wallet backup file.
- **HD groups** — add as many Legacy and SegWit accounts as you like from the same phrase; rename any group by double-clicking it.
- **Foreign-path rescan** — if your phrase was previously used in another wallet under a different derivation path, the scanner finds those balances and shows them as real, spendable accounts.
- **Watch-only** — add addresses to watch balances with no spending power, and export your xpub so other watch-only tools can track the same wallet.
- **Legacy migration** — detect and sweep funds from old single-key wallets into the HD structure.

### Sending & receiving
- Send, receive, and **sign/verify messages** with your address.
- **Multi-send**: up to 7 recipients in a single transaction (the network's relay policy caps one-payment outputs at 7; the protocol itself allows 255).
- **Bulk token payouts**: 35 people? The wallet splits the list into batches of 7, chains each batch's change into the next, and reports every transaction ID with explorer links.
- **Live fee rate** pulled from the network's recommended-fees API, rounded up so payments don't stick.
- **Conflict-aware errors** — if a send can't be relayed (a mempool conflict, missing inputs), the wallet tells you exactly why instead of failing silently.

![The send panel: recipient, amount and fee controls](docs/screenshot-send.png)

### Tokens
- Omni Layer balances, history, and sends on the same address as your coin.
- **Curated / All** toggle so random token spam doesn't clutter the list, plus your own allowlist.
- USD values from a price feed, with TSD held at its $1.00 peg.

### Offline signing with HME Vault
- Pair a Vault device by scanning its QR code, then sign transactions without ever putting your password or keys on the online machine.
- Supports plain TXC payments **and** bulk Omni token payouts (up to 7 recipients per batch, batches chained).
- Every unsigned package shows the exact recipient list and amounts before the Vault is asked to approve anything.

### Everyday quality
- Installable as a home-screen app (Android, iOS, desktop).
- Address book, per-address labels, wallet naming.
- Encrypted wallet backup you can download and restore.
- One-tap **Lock** wipes the unlocked keys from memory; repeated wrong passwords trigger a growing lockout.

---

## Install it as an app

The wallet ships as a web app you can install — no app store, no review queue.

1. Open <https://wallet.texitcoin.org> in your browser.
2. Tap **How to install** in the header (Android and desktop offer a one-tap install; iPhone shows Share → Add to Home Screen).
3. Launch it from your home screen — it opens full-screen with its own icon.

> The installed app keeps its own copy of wallet data, separate from the browser tab,
> so you'll import your recovery phrase into it once.
>
> An Android package (`.apk` / `.aab`) can be produced from the live site with
> [PWABuilder](https://www.pwabuilder.com) using package name `org.texitcoin.wallet`.

---

## Running it locally

Requires [Bun](https://bun.sh) (or npm) and Node 20+.

```bash
bun install
bun run dev      # http://localhost:8080
bun run build    # production build
bun run lint     # eslint
```

Chain data comes from an Esplora-compatible indexer. By default the wallet uses the
public explorer; to point it at your own node, set the `TXC_MEMPOOL` environment
variable (server-side) to your indexer's origin, e.g. `https://mempool.texitcoin.org`.

---

## Architecture

```
src/
  routes/
    index.tsx                the wallet itself
    __root.tsx               head metadata, theme, install tags
    terms.tsx / privacy.tsx / manifesto.tsx
    api/esplora/$.ts         same-origin proxy to the chain indexer
  components/wallet/
    Wallet.tsx               main wallet UI (balance, groups, send/receive/sign/history)
    MigrationScreen.tsx      create / import / restore
    VaultSignerDialog.tsx    offline QR signing flow
    VaultBulkTokenPanel.tsx  bulk token payouts via Vault
    BulkTokenSend.tsx        multi-recipient token sends + transaction IDs
    HdGroupPanel.tsx         HD account groups
    WatchOnlyDialog.tsx      watch-only / xpub import
    ContactsDialog.tsx       address book
    SettingsDialog.tsx       settings
    InstallButton.tsx        home-screen install
  lib/txc/
    crypto.ts                AES-256-GCM vault, PBKDF2 key derivation
    wallet.ts                BIP39 / BIP32 key handling
    hd.ts, change.ts         HD derivation, change-branch addresses
    omni.ts, tokens.ts       Omni Layer encoding, token metadata, price feeds
    token-bulk.ts, token-send.ts
    vault-signer.ts          Vault pairing, PSBT build, signed-tx checks
    esplora.ts, network.ts   chain calls and network parameters
    legacy-import.ts         old single-key wallet sweep
    storage.ts, throttle.ts  local vault storage, unlock lockout
public/
  manifest.webmanifest       installable-app manifest
  icons/, favicon.png        app icons
```

Stack: React 19 + TanStack Start, Tailwind v4, shadcn/ui, `bitcoinjs-lib`,
`@yudiel/react-qr-scanner`, `qrcode`.

---

## Security

### What protects your keys
- **Encrypted at rest.** The wallet (recovery phrase, imported keys) is stored as
  AES-256-GCM ciphertext in your browser. The key is derived from your password with
  PBKDF2-SHA256 at **250,000 iterations** and a fresh random salt and IV per blob —
  the stored file contains no password and no plaintext key material.
- **Password never leaves the page.** It is used only to derive the decryption key
  locally; it is not sent anywhere and not logged.
- **Lock & lockout.** Locking wipes the unlocked keys from memory. Repeated wrong
  passwords trigger a growing lockout, so guessing isn't practical.
- **Nothing is uploaded.** There is no account, no sync, no analytics, and no
  telemetry. The server only ever sees ordinary chain-data requests (balances,
  transactions, fees, prices) — never your keys, password, or which addresses are
  yours beyond the lookups you trigger.
- **No service worker, no offline cache.** The installable app is manifest-only, so
  there's no cached copy of the app that could go stale or serve old code.

### How network traffic is handled
- All chain calls go through a **same-origin proxy** (`/api/esplora`) rather than
  directly to an explorer. The proxy only accepts Esplora-style paths — it can't be
  used as an open relay to arbitrary hosts.
- The proxy **never reflects the upstream content type**: responses are returned as
  JSON or plain text only, so a compromised indexer cannot inject script running on
  the wallet's own origin.
- Private endpoints (a private indexer, the price feed) are held in server-side
  secrets, so API keys are never shipped to browsers.

### What we do *not* claim
- **No formal audit.** The wallet has had an internal security review and fixes, but
  no third-party audit. Treat it as beta software.
- **No recovery without your phrase.** If you lose your password or recovery phrase,
  no one can restore your funds — by design.
- **Malware on your machine can still see what you see.** A compromised browser or
  keylogger is out of scope for any browser wallet; for large balances use offline
  Vault signing.
- **Token creation is untrusted.** Anyone can create a token with any name; the
  curated allowlist exists for exactly this reason.

### Known limitations
- Beta: interfaces and file formats may still change.
- No offline mode (the app needs a connection).
- On iPhone, the installed app stores wallet data separately from Safari.
- Multi-send is capped at 7 recipients per transaction by node relay policy.

---

## Privacy

The wallet collects nothing. There is no account, no email, no usage tracking, and no
crash reporting. Your addresses, labels, contacts, and wallet names live in your
browser's local storage on your device. Clearing your browser data removes them —
which is why the wallet insists you keep your recovery phrase somewhere safe.

See [Privacy](https://wallet.texitcoin.org/privacy),
[Terms](https://wallet.texitcoin.org/terms), and the
[Manifesto](https://wallet.texitcoin.org/manifesto).

---

## Reporting an issue

Found a bug, or a way funds could be at risk? Open a GitHub issue, or reach out
through [honest.money](https://honest.money). For anything that could put real
funds at risk, please disclose privately first so it can be fixed before it's public.

---

## Part of the Honest Money Ecosystem

This wallet is one piece of the [Honest Money Ecosystem](https://honest.money) — the
networks (TXC, ISK, ZCU), coins, tools, apps and dapps built around honest money.

- TEXITcoin blockchain & Omni Layer: <https://texitcoin.org/build>
- ZCU: <https://zerochill.com/build>
- TEXITcoin explorer: <https://mempool.texitcoin.org>

---

## License

No license file has been chosen yet — the code is not licensed for reuse until one is
added. Ask before copying or redistributing.
