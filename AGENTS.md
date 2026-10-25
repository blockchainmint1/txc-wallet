
- Pooled HD sends route change to a fresh change-branch address from src/lib/txc/change.ts (lookahead derived at unlock, local high-water mark); why: avoids address reuse while the mnemonic is unavailable at send time.
- The esplora proxy never reflects upstream content-type (JSON or plain text only); why: a compromised explorer must not serve script on the wallet origin.
