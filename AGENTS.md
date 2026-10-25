
- Pooled HD sends route change to a fresh change-branch address from src/lib/txc/change.ts (lookahead derived at unlock, local high-water mark); why: avoids address reuse while the mnemonic is unavailable at send time.
- The esplora proxy never reflects upstream content-type (JSON or plain text only); why: a compromised explorer must not serve script on the wallet origin.
- The wallet ships as a manifest-only installable app (public/manifest.webmanifest + public/icons, no service worker); why: home-screen install without offline cache risk, and the Android package is produced from the live URL rather than in-repo.
- Wallet setup reuses VaultSignerDialog with an optional pairing entry step; why: camera pairing and signing stay identical before and after a local wallet is created, without requiring a local seed.
- All camera scanners use the shared wallet Scanner wrapper with a bundled, pinned ZXing reader and disabled audio; why: QR detection must work under the wallet's same-origin security policy without CDN downloads or blocked data-audio.
