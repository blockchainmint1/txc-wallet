// Build, sign, and broadcast Omni Class-C transactions: send, mint (grant),
// burn (revoke). Reuses the wallet's UTXO + signing pipeline; the omni
// payload rides as an OP_RETURN output and a dust output goes to the
// receiver (or back to self for mint/burn).
import {
  buildAndSignWithOutputs,
  validateTxcAddress,
  normalizeTxcAddress,
  type AccountKey,
} from "@/lib/txc/wallet";
import { esplora, partitionMatureUtxos } from "@/lib/txc/esplora";
import {
  buildOmniSimpleSendScript,
  buildOmniGrantScript,
  buildOmniRevokeScript,
  toOmniUnits,
  isOmniCompatibleAddress,
  OMNI_SEGWIT_ERROR,
} from "@/lib/txc/omni";
import { TXC_DUST_SATS, TXC_DEFAULT_FEE_RATE } from "@/lib/txc/network";

export interface TokenBroadcastResult {
  txid: string;
  feeSats: number;
}

interface BaseArgs {
  account: AccountKey;
  propertyId: number;
  divisible: boolean;
  /** Human-typed token amount (e.g. "12.5"). */
  amount: string;
  feeRate?: number;
}

async function selectUtxos(
  account: AccountKey,
  requiredSats: number,
  feeRate: number,
  numOuts: number,
) {
  const utxos = await esplora.addressUtxosResolved(account.address);
  const confirmedAll = utxos.filter((u) => u.status.confirmed);
  const tip = await esplora.tipHeight();
  const { mature } = await partitionMatureUtxos(confirmedAll, tip);
  if (mature.length === 0) throw new Error("No confirmed UTXOs available for fee/dust");
  mature.sort((a, b) => b.value - a.value);
  const selected: typeof mature = [];
  let total = 0;
  for (const u of mature) {
    selected.push(u);
    total += u.value;
    const estFee = (10 + 148 * selected.length + 34 * (numOuts + 1) + 50) * feeRate;
    if (total >= requiredSats + estFee) return selected;
  }
  throw new Error("Insufficient TXC to cover dust + fee");
}

export async function sendToken(
  args: BaseArgs & { to: string },
): Promise<TokenBroadcastResult> {
  const feeRate = args.feeRate ?? TXC_DEFAULT_FEE_RATE;
  const to = normalizeTxcAddress(args.to);
  const ok = await validateTxcAddress(to);
  if (!ok) throw new Error(`Invalid recipient address: ${args.to}`);
  if (!isOmniCompatibleAddress(to)) throw new Error(OMNI_SEGWIT_ERROR);
  const units = toOmniUnits(args.amount, args.divisible ? 8 : 0);
  if (units <= 0n) throw new Error("Amount must be greater than zero");
  const script = buildOmniSimpleSendScript(args.propertyId, units);
  const selected = await selectUtxos(args.account, TXC_DUST_SATS, feeRate, 2);
  const { hex, feeSats } = await buildAndSignWithOutputs({
    account: args.account,
    utxos: selected,
    outputs: [
      { address: to, amountSats: TXC_DUST_SATS },
      { script, amountSats: 0 },
    ],
    feeRate,
  });
  const txid = await esplora.broadcast(hex);
  return { txid, feeSats };
}

export async function mintToken(
  args: BaseArgs & { memo?: string },
): Promise<TokenBroadcastResult> {
  const feeRate = args.feeRate ?? TXC_DEFAULT_FEE_RATE;
  const units = toOmniUnits(args.amount, args.divisible ? 8 : 0);
  if (units <= 0n) throw new Error("Amount must be greater than zero");
  const script = buildOmniGrantScript(args.propertyId, units, args.memo ?? "");
  // Mint/burn payloads typically need a reference output: send dust to self.
  const selected = await selectUtxos(args.account, TXC_DUST_SATS, feeRate, 2);
  const { hex, feeSats } = await buildAndSignWithOutputs({
    account: args.account,
    utxos: selected,
    outputs: [
      { address: args.account.address, amountSats: TXC_DUST_SATS },
      { script, amountSats: 0 },
    ],
    feeRate,
  });
  const txid = await esplora.broadcast(hex);
  return { txid, feeSats };
}

export async function burnToken(
  args: BaseArgs & { memo?: string },
): Promise<TokenBroadcastResult> {
  const feeRate = args.feeRate ?? TXC_DEFAULT_FEE_RATE;
  const units = toOmniUnits(args.amount, args.divisible ? 8 : 0);
  if (units <= 0n) throw new Error("Amount must be greater than zero");
  const script = buildOmniRevokeScript(args.propertyId, units, args.memo ?? "");
  const selected = await selectUtxos(args.account, TXC_DUST_SATS, feeRate, 2);
  const { hex, feeSats } = await buildAndSignWithOutputs({
    account: args.account,
    utxos: selected,
    outputs: [
      { address: args.account.address, amountSats: TXC_DUST_SATS },
      { script, amountSats: 0 },
    ],
    feeRate,
  });
  const txid = await esplora.broadcast(hex);
  return { txid, feeSats };
}
