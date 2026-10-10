// Bulk (payroll) sending of Omni tokens.
//
// Before the Send To Many activation block, one Class-C transaction can only
// credit a single reference output, so bulk means a *sequence* of transactions.
// After activation, up to 7 receivers share one transaction (node relays one
// OP_RETURN per tx, which fits 7 receivers) — and the sequence only applies
// past that per-transaction cap. In both modes each transaction's change
// output is fed straight back into the pool as an input for the next one, so
// we never wait for confirmations between payouts.
//
// Mempool ancestor limits (25 on most nodes) cap a single unbroken chain, so
// we start from as many mature UTXOs as we can and warn above that count.
import {
  buildAndSignWithOutputs,
  validateTxcAddress,
  normalizeTxcAddress,
  type AccountKey,
} from "@/lib/txc/wallet";
import { esplora, partitionMatureUtxos } from "@/lib/txc/esplora";
import {
  buildOmniSimpleSendScript,
  buildOmniSendToManyScripts,
  toOmniUnits,
  isOmniCompatibleAddress,
  OMNI_SEGWIT_ERROR,
} from "@/lib/txc/omni";
import { TXC_DUST_SATS, TXC_DEFAULT_FEE_RATE } from "@/lib/txc/network";

export interface BulkTokenRecipient {
  address: string;
  /** Human-typed token amount, e.g. "125.50". */
  amount: string;
}

export interface BulkTokenResult extends BulkTokenRecipient {
  txid?: string;
  feeSats?: number;
  error?: string;
}

interface PoolUtxo {
  txid: string;
  vout: number;
  value: number;
}

/** Max unconfirmed ancestors most nodes accept in one chain. */
export const MEMPOOL_CHAIN_LIMIT = 24;

/** Block where Omni Send To Many (type 7) switches on for TXC mainnet (v0.26.1). */
export const STM_ACTIVATION_HEIGHT = 364_100;
/**
 * Max receivers per Send To Many transaction *with this builder*. The protocol
 * allows 255, but the TXC node's relay policy rejects more than one OP_RETURN
 * per transaction ("multi-op-return", verified with testmempoolaccept), and one
 * OP_RETURN holds 80 bytes: "omni" (4) + header (9) + 9 per receiver ⇒ 7.
 * Larger lists are split into chained 7-receiver transactions.
 */
export const STM_BATCH_SIZE = 7;
/** The protocol's own receiver cap (uint8 index). */
export const STM_PROTOCOL_MAX = 255;

export async function isSendToManyActive(): Promise<boolean> {
  try {
    return (await esplora.tipHeight()) >= STM_ACTIVATION_HEIGHT;
  } catch {
    return false;
  }
}

export interface BulkTokenArgs {
  account: AccountKey;
  propertyId: number;
  divisible: boolean;
  recipients: BulkTokenRecipient[];
  feeRate?: number;
  onProgress?: (done: number, total: number, last: BulkTokenResult) => void;
}

/** Validate a payout list and total it up, without touching the network. */
export async function validateBulkTokenList(
  recipients: BulkTokenRecipient[],
  divisible: boolean,
): Promise<{ normalized: BulkTokenRecipient[]; totalUnits: bigint; errors: string[] }> {
  const errors: string[] = [];
  const normalized: BulkTokenRecipient[] = [];
  let totalUnits = 0n;
  for (const r of recipients) {
    const addr = normalizeTxcAddress((r.address ?? "").trim());
    if (!addr) {
      errors.push("Empty recipient address");
      continue;
    }
    const ok = await validateTxcAddress(addr);
    if (!ok) {
      errors.push(`Invalid address: ${r.address}`);
      continue;
    }
    if (!isOmniCompatibleAddress(addr)) {
      errors.push(`${addr} is a segwit (txc1…) address — ${OMNI_SEGWIT_ERROR}`);
      continue;
    }
    let units = 0n;
    try {
      units = toOmniUnits(r.amount, divisible ? 8 : 0);
    } catch {
      errors.push(`Invalid amount for ${addr}: ${r.amount}`);
      continue;
    }
    if (units <= 0n) {
      errors.push(`Amount must be greater than zero for ${addr}`);
      continue;
    }
    totalUnits += units;
    normalized.push({ address: addr, amount: r.amount.trim() });
  }
  return { normalized, totalUnits, errors };
}

function estFee(inputs: number, feeRate: number, isSegwit: boolean, outs = 2): number {
  const perInput = isSegwit ? 68 : 148;
  return Math.max((11 + perInput * inputs + 34 * outs + 50 + 9 * outs) * feeRate, 250);
}

function takeInputs(
  pool: PoolUtxo[],
  needSats: number,
  feeRate: number,
  isSegwit: boolean,
  outs = 2,
): PoolUtxo[] {
  const sorted = [...pool].sort((a, b) => b.value - a.value);
  const picked: PoolUtxo[] = [];
  let total = 0;
  for (const u of sorted) {
    picked.push(u);
    total += u.value;
    if (total >= needSats + estFee(picked.length, feeRate, isSegwit, outs)) return picked;
  }
  throw new Error("Insufficient TXC to cover dust + fee for the remaining payouts");
}

/**
 * Send one Omni token to many recipients, one transaction each, chaining
 * change so no confirmation wait is needed between payouts.
 */
export async function bulkSendToken(args: BulkTokenArgs): Promise<BulkTokenResult[]> {
  const feeRate = args.feeRate ?? TXC_DEFAULT_FEE_RATE;
  const isSegwit = args.account.type === "segwit";

  const { normalized, errors } = await validateBulkTokenList(args.recipients, args.divisible);
  if (errors.length) throw new Error(errors.join("\n"));
  if (normalized.length === 0) throw new Error("No recipients");

  const utxos = await esplora.addressUtxosResolved(args.account.address);
  const tip = await esplora.tipHeight();
  const { mature } = await partitionMatureUtxos(
    utxos.filter((u) => u.status.confirmed),
    tip,
  );
  if (mature.length === 0) throw new Error("No confirmed UTXOs available for fee/dust");

  let pool: PoolUtxo[] = mature.map((u) => ({ txid: u.txid, vout: u.vout, value: u.value }));

  // After the v0.26.1 activation block, pack up to STM_BATCH_SIZE payouts into one
  // Send To Many transaction: vouts 0..n-1 = recipient dust, n..n+k-1 = the
  // chained OP_RETURN payload outputs (the packet spans k outputs), n+k =
  // change. The payload's receiver indices point at vouts 0..n-1.
  if (tip >= STM_ACTIVATION_HEIGHT) {
    const results: BulkTokenResult[] = [];
    for (let i = 0; i < normalized.length; i += STM_BATCH_SIZE) {
      const batch = normalized.slice(i, i + STM_BATCH_SIZE);
      try {
        const receivers = batch.map((r, idx) => ({
          vout: idx,
          amount: toOmniUnits(r.amount, args.divisible ? 8 : 0),
        }));
        const scripts = buildOmniSendToManyScripts(args.propertyId, receivers);
        if (scripts.length > 1) {
          throw new Error("Batch too large for one payment note — the node accepts only one per transaction");
        }
        const needSats = TXC_DUST_SATS * batch.length;
        const outs = batch.length + scripts.length + 1;
        const selected = takeInputs(pool, needSats, feeRate, isSegwit, outs);
        const { hex, feeSats } = await buildAndSignWithOutputs({
          account: args.account,
          utxos: selected,
          outputs: [
            ...batch.map((r) => ({ address: r.address, amountSats: TXC_DUST_SATS })),
            ...scripts.map((script) => ({ script, amountSats: 0 })),
          ],
          feeRate,
        });
        const txid = await esplora.broadcast(hex);
        const spent = new Set(selected.map((u) => `${u.txid}:${u.vout}`));
        pool = pool.filter((u) => !spent.has(`${u.txid}:${u.vout}`));
        const totalIn = selected.reduce((s, u) => s + u.value, 0);
        const change = totalIn - needSats - feeSats;
        if (change >= 10_000) pool.push({ txid, vout: batch.length + scripts.length, value: change });
        const share = Math.round(feeSats / batch.length);
        for (const r of batch) {
          const row: BulkTokenResult = { ...r, txid, feeSats: share };
          results.push(row);
          args.onProgress?.(results.length, normalized.length, row);
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        for (const r of batch) {
          const row: BulkTokenResult = { ...r, error: msg };
          results.push(row);
          args.onProgress?.(results.length, normalized.length, row);
        }
        break;
      }
    }
    return results;
  }

  const results: BulkTokenResult[] = [];
  for (let i = 0; i < normalized.length; i++) {
    const r = normalized[i];
    try {
      const units = toOmniUnits(r.amount, args.divisible ? 8 : 0);
      const script = buildOmniSimpleSendScript(args.propertyId, units);
      const selected = takeInputs(pool, TXC_DUST_SATS, feeRate, isSegwit);
      const { hex, feeSats } = await buildAndSignWithOutputs({
        account: args.account,
        utxos: selected,
        outputs: [
          { address: r.address, amountSats: TXC_DUST_SATS },
          { script, amountSats: 0 },
        ],
        feeRate,
      });
      const txid = await esplora.broadcast(hex);

      // Consume the spent inputs and re-add the change output (index 2:
      // recipient dust, OP_RETURN, change) so the next payout can chain on it.
      const spent = new Set(selected.map((u) => `${u.txid}:${u.vout}`));
      pool = pool.filter((u) => !spent.has(`${u.txid}:${u.vout}`));
      const totalIn = selected.reduce((s, u) => s + u.value, 0);
      const change = totalIn - TXC_DUST_SATS - feeSats;
      if (change >= 10_000) pool.push({ txid, vout: 2, value: change });

      const row: BulkTokenResult = { ...r, txid, feeSats };
      results.push(row);
      args.onProgress?.(i + 1, normalized.length, row);
    } catch (e) {
      const row: BulkTokenResult = {
        ...r,
        error: e instanceof Error ? e.message : String(e),
      };
      results.push(row);
      args.onProgress?.(i + 1, normalized.length, row);
      // Chained state is unreliable after a failure — stop rather than
      // double-spending or silently skipping the rest.
      break;
    }
  }
  return results;
}
