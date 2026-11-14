# Roadmap

## Exact derivation-path browser
- [x] Password-gated exact path lookup and public-only sibling navigation
- [x] Address, explorer link, confirmed/pending TXC and transaction counts
- [x] Verify tests and desktop/mobile flow; provide auditor handoff

## Auditor QR recommendations
- [x] Same-origin pinned decoder, no source WASM import or relaxed CSP
- [x] Wait for decoder readiness before opening any camera
- [x] Shared QR-only reader and visible errors across every scanner
- [x] Verify camera pairing, multipart capture, and decoder failure handling

## Publish + leftover table lockdown
- [x] Auditor approved; publishing requested to wallet.texitcoin.org (serves HTTP 200, correct title)
- [x] Closed public reads on retired omni_txs / omni_sync_state (tables kept, access rules removed)
- [x] Re-scanned: no security issues found by basic checks

## Affiliate tracking (honest.money) — DONE
- [x] Referral snippet (hm.js) in page head — verified: ref saved, visit counted
- [x] CSP allows honest.money script + visit ping
- [x] Server-side hub event reporter (service code: txc-wallet)
- [x] HME_ECOSYSTEM site key saved (fresh key works — event accepted)
- [x] End-to-end test passed: wallet_download accepted by honest.money on wallet creation
