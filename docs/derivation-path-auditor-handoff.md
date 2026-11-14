# Exact derivation-path browser — auditor handoff

Date: 2026-11-14
Status: Preview only; third-party security review required before publication.

## Scope

Adds a magnifying-glass control next to the wallet's address-rescan control. Users select a local seed wallet, enter a full BIP32 path, choose Legacy or native SegWit output, and re-enter the wallet password. Results include the exact path, address, confirmed TXC, net pending TXC, transaction counts, copy, and explorer link. Previous/next navigate the final unhardened index through public derivation material.

No backend, schema, permission, CSP, affiliate, QR, fee, send, receive-address allocation, or change-allocation logic was changed. Imported WIF-only wallets are excluded. Airgapped Vault path browsing is not implemented; this feature inspects local encrypted seed wallets only. No funds were sent for testing.

## Files and security boundaries

- `src/lib/txc/derivation-path.ts`: strict parser accepts full paths with numeric indices and `'`, `h`, or `H` hardened markers, normalizes them, rejects overflow beyond 2147483647, wildcards, negative/fractional indices, root-only and trailing-slash paths. Output depth limited to 255 BIP32 components.
- `src/lib/txc/wallet.ts`: new `browseDerivationPath` uses existing BIP32/network/address libraries and the saved phrase exactly as stored. No phrase normalization or changes to existing derivation behavior. Clears derived seed bytes in `finally`. Returns only address, path, index, and an optional closure deriving unhardened siblings from a neutered parent. Hardened final indices return no sibling closure. No signer or private key returned.
- `src/components/wallet/Wallet.tsx`: password-gated callback decrypts locally, checks the existing failed-attempt throttle, records password failures/success, selects the explicit seed, and releases both primary phrase and extra-seed payload references in `finally`. Does not save the decrypted payload or add accounts.
- `src/components/wallet/DerivationPathDialog.tsx`: password cleared on completion/close. Public browser and results cleared on close/reopen. Request-generation guards prevent late derivation results repopulating a closed dialog. Balance requests ignore stale results, use the existing same-origin explorer proxy, and report unavailable balances rather than treating errors as zero.
- `src/lib/txc/derivation-path.test.ts`: five derivation/parser boundary tests; existing two security tests rerun unchanged.
- `AGENTS.md` and `roadmap.md`: architecture rule and completion tracking.

## Verification performed

`bunx vitest run src/lib/txc/derivation-path.test.ts src/lib/txc/security-fixes.test.ts`: 7/7 passed.

Browser testing on a fresh local wallet using a publicly known, zero-balance test phrase:

1. Imported a local seed wallet through the UI.
2. Wrong password produced the expected error.
3. Exact native legacy path matched existing derivation; next/previous changed only the final index.
4. Foreign SegWit path `m/84'/0'/3'/1/27` produced `txc1qsj7e52468yf08j79wy4vq0sujdww9nd2exremv`; actual explorer read returned zero confirmed/pending balance and zero transactions.
5. Encrypted `txc-wallet-vault-v1` value was byte-for-byte unchanged after browsing.
6. Closing/reopening cleared password and result.
7. Desktop 1280×1800 and mobile 390×844 screenshots inspected; dialog fit without horizontal overflow.
8. Latest preview build log reported `build OK`.

## Limitations and suggested independent review

- JavaScript cannot guarantee erasure of immutable mnemonic strings or all temporary key objects. Existing browser compromise/XSS risks remain; no stronger memory-erasure claim is made.
- Parent public derivation material exists in memory while browsing and is privacy-sensitive; verify closure and dismissal behavior independently.
- Validate lock/throttle boundaries, multiple extra-seed selection, rapid close/reopen and request races independently. Automated UI testing exercised one primary seed, not every imported-seed configuration.
- Address format selection is explicit, independent of purpose number; no wrapped SegWit or Taproot support claimed.
- Balance is TXC only, not Omni token holdings or spendability after coinbase maturity.
- Hardened last indices need a fresh password-gated lookup for each sibling.
- No real-money transaction, no publication, and no independent third-party audit occurred during this implementation.

The shareable handoff includes the complete feature patch after this report so the auditor can inspect the actual code, not only this summary.