DROP POLICY IF EXISTS "Anyone can read omni_txs" ON public.omni_txs;
DROP POLICY IF EXISTS "Anyone can read omni_sync_state" ON public.omni_sync_state;
REVOKE SELECT ON public.omni_txs FROM anon, authenticated;
REVOKE SELECT ON public.omni_sync_state FROM anon, authenticated;
COMMENT ON TABLE public.omni_txs IS 'DEPRECATED: old token-sync table, no longer read by the wallet. Kept for reference; public access closed.';
COMMENT ON TABLE public.omni_sync_state IS 'DEPRECATED: old token-sync bookkeeping table, no longer read by the wallet. Kept for reference; public access closed.';