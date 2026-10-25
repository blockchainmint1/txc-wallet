# Roadmap

## Affiliate tracking (honest.money)
- [x] Referral snippet (hm.js) in page head — verified: ref saved, visit counted
- [x] CSP allows honest.money script + visit ping
- [x] Server-side hub event reporter (service code: txc-wallet, confirmed by Bobby)
- [x] HME_ECOSYSTEM site key saved
- [x] End-to-end test: wallet_download fires on first unlock
- [ ] BLOCKED: honest.money rejects the saved key (401). Bobby to confirm with the honest.money team that the key is active for site code "txc-wallet" with the activity:write permission, then re-save it. Retries automatically on next unlock once fixed.
