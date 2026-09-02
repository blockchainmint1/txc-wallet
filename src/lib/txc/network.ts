// TEXITcoin network parameters (Litecoin-fork, Scrypt PoW).
// Confirmed: P2PKH 0x42 (T...), SLIP-44 696969, message prefix.
// Confirmed: WIF 0xC1 (legacy V... private keys), P2SH 0x32, BIP32 = Bitcoin defaults.
// All chain calls hit the Esplora-compatible API at mempool.texitcoin.org.
export const TXC_NETWORK = {
  messagePrefix: "Texitcoin Signed Message:\n",
  bech32: "txc", // not in active on-chain use; legacy P2PKH only in v1
  bip32: {
    public: 0x0488b21e,
    private: 0x0488ade4,
  },
  pubKeyHash: 0x42,
  scriptHash: 0x32,
  wif: 0xc1,
} as const;

export const TXC_COIN_TYPE = 696969;
// BIP44 — legacy P2PKH addresses (T…)
export const TXC_DERIVATION_BASE = `m/44'/${TXC_COIN_TYPE}'/0'/0`;
// BIP84 — native SegWit P2WPKH addresses (txc1q…)
export const TXC_BIP84_BASE = `m/84'/${TXC_COIN_TYPE}'/0'/0`;
export const TXC_DECIMALS = 8;
export const TXC_DUST_SATS = 10_000;
export const TXC_DEFAULT_FEE_RATE = 5; // sat/vB, padded above the 1 sat/vB the explorer suggests

// All chain calls go through the same-origin proxy at /api/esplora, which
// forwards to the indexer configured in the TXC_MEMPOOL secret server-side
// (fallback: public mempool.texitcoin.org). Client code never talks to the
// upstream directly.
export const TXC_API_BASE = "/api/esplora";
export const TXC_EXPLORER_TX = (txid: string) =>
  `https://mempool.texitcoin.org/tx/${txid}`;
export const TXC_EXPLORER_ADDR = (addr: string) =>
  `https://mempool.texitcoin.org/address/${addr}`;
