// Omni Layer (Class C) payload builders + decoder.
// Class C wraps token operations inside a regular TXC transaction:
//   vout[0] = dust output to recipient
//   vout[1] = OP_RETURN <"omni" marker | version | type | …payload>
//   vout[2] = change to sender
// All payloads are big-endian; integer fields are fixed-width.
//
// Pure functions — no network, no bitcoinjs dependency. The output of
// `buildOmni*Script` is a raw scriptPubKey suitable to pass into
// `buildAndSignWithOutputs` in wallet.ts.

const OMNI_MARKER = new Uint8Array([0x6f, 0x6d, 0x6e, 0x69]); // "omni"

function u16be(n: number): Uint8Array {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, n, false);
  return b;
}
function u32be(n: number): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n, false);
  return b;
}
function u64be(n: bigint): Uint8Array {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, n, false);
  return b;
}
function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((s, p) => s + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}
function cstr(s: string): Uint8Array {
  const bytes = new TextEncoder().encode(s ?? "");
  return concat(bytes, new Uint8Array([0]));
}

/** Wrap a payload body in marker(4) + version(2) and return an OP_RETURN scriptPubKey. */
function wrapPayloadToScript(body: Uint8Array): Uint8Array {
  const data = concat(OMNI_MARKER, u16be(0), body); // version = 0
  return opReturnScript(data);
}

/** Build OP_RETURN <data> scriptPubKey, with the right push opcode for data length. */
export function opReturnScript(data: Uint8Array): Uint8Array {
  if (data.length <= 75) {
    return concat(new Uint8Array([0x6a, data.length]), data);
  }
  if (data.length <= 255) {
    return concat(new Uint8Array([0x6a, 0x4c, data.length]), data);
  }
  throw new Error(`OP_RETURN payload too long: ${data.length} bytes`);
}

// ---------- builders ----------

/** Type 0 — Simple Send. */
export function buildOmniSimpleSendScript(propertyId: number, amount: bigint): Uint8Array {
  const body = concat(u16be(0), u32be(propertyId), u64be(amount));
  return wrapPayloadToScript(body);
}

/**
 * Type 7 — Send To Many. Receivers are referenced by their *output index* in
 * the funding transaction, so the caller must lay out dust outputs in the same
 * order as `receivers` and place the returned payload outputs *after* them.
 *
 * The packet is 9 + 9n bytes, which exceeds one OP_RETURN's 80-byte standardness
 * limit long before the 255-receiver encoding cap. Per the Omni spec's multi-packet
 * Class C rule, the payload is chained across several OP_RETURN outputs: every
 * output's data starts with the "omni" marker (stripped by the parser) and the
 * chunks are concatenated in ascending vout order.
 */
export function buildOmniSendToManyScripts(
  propertyId: number,
  receivers: { vout: number; amount: bigint }[],
): Uint8Array[] {
  if (receivers.length === 0 || receivers.length > 255) throw new Error("Send To Many needs 1–255 receivers");
  const parts: Uint8Array[] = [u16be(7), u32be(propertyId), new Uint8Array([receivers.length])];
  for (const r of receivers) {
    if (r.vout < 0 || r.vout > 255) throw new Error("Output index out of range");
    parts.push(new Uint8Array([r.vout]), u64be(r.amount));
  }
  // Packet = version + payload only. splitClassCChunks adds the "omni" marker
  // to each chunk, so it must NOT already be in the packet (else "omniomni").
  const packet = concat(u16be(0), ...parts);
  return splitClassCChunks(packet).map(opReturnScript);
}

/** Legacy single-output variant — the payload must fit one OP_RETURN (≤ 7 receivers). */
export function buildOmniSendToManyScript(
  propertyId: number,
  receivers: { vout: number; amount: bigint }[],
): Uint8Array {
  const parts: Uint8Array[] = [u16be(7), u32be(propertyId), new Uint8Array([receivers.length])];
  for (const r of receivers) {
    if (r.vout < 0 || r.vout > 255) throw new Error("Output index out of range");
    parts.push(new Uint8Array([r.vout]), u64be(r.amount));
  }
  return wrapPayloadToScript(concat(...parts));
}

/** Build the full Class-C packet bytes (marker + version + payload body). */
function wrapPayloadToScriptBytes(body: Uint8Array): Uint8Array {
  return concat(OMNI_MARKER, u16be(0), body); // version = 0
}

/**
 * Chain a Class-C packet across multiple OP_RETURN outputs: each chunk carries
 * at most 80 data bytes (relay standardness), of which the leading "omni"
 * marker is overhead — so 76 packet bytes survive per output. Every chunk is
 * re-prefixed with the marker, which the parser strips before concatenating.
 */
export function splitClassCChunks(packet: Uint8Array): Uint8Array[] {
  const CHUNK_PAYLOAD = 80 - OMNI_MARKER.length; // 76
  const chunks: Uint8Array[] = [];
  for (let off = 0; off < packet.length; off += CHUNK_PAYLOAD) {
    chunks.push(concat(OMNI_MARKER, packet.subarray(off, off + CHUNK_PAYLOAD)));
  }
  return chunks;
}

/** Type 50 — Create Property (Fixed Issuance). */
export function buildOmniCreateFixedScript(opts: {
  ecosystem: 1 | 2;
  propertyType: 1 | 2; // 1 = indivisible, 2 = divisible
  category: string;
  subcategory: string;
  name: string;
  url: string;
  data: string;
  amount: bigint;
}): Uint8Array {
  const body = concat(
    u16be(50),
    new Uint8Array([opts.ecosystem]),
    u16be(opts.propertyType),
    u32be(0), // previous property id
    cstr(opts.category),
    cstr(opts.subcategory),
    cstr(opts.name),
    cstr(opts.url),
    cstr(opts.data),
    u64be(opts.amount),
  );
  return wrapPayloadToScript(body);
}

/** Type 54 — Create Property (Managed Issuance). */
export function buildOmniCreateManagedScript(opts: {
  ecosystem: 1 | 2;
  propertyType: 1 | 2;
  category: string;
  subcategory: string;
  name: string;
  url: string;
  data: string;
}): Uint8Array {
  const body = concat(
    u16be(54),
    new Uint8Array([opts.ecosystem]),
    u16be(opts.propertyType),
    u32be(0),
    cstr(opts.category),
    cstr(opts.subcategory),
    cstr(opts.name),
    cstr(opts.url),
    cstr(opts.data),
  );
  return wrapPayloadToScript(body);
}

/** Type 55 — Grant tokens (managed property only). */
export function buildOmniGrantScript(propertyId: number, amount: bigint, memo = ""): Uint8Array {
  const body = concat(u16be(55), u32be(propertyId), u64be(amount), cstr(memo));
  return wrapPayloadToScript(body);
}

/** Type 56 — Revoke tokens (managed property only). */
export function buildOmniRevokeScript(propertyId: number, amount: bigint, memo = ""): Uint8Array {
  const body = concat(u16be(56), u32be(propertyId), u64be(amount), cstr(memo));
  return wrapPayloadToScript(body);
}

// ---------- amount helpers ----------

/** Convert a human-typed decimal amount + decimals → Omni 8-byte integer units. */
export function toOmniUnits(amount: string, decimals: number): bigint {
  const trimmed = (amount ?? "").trim();
  if (!trimmed) return 0n;
  if (!/^\d+(\.\d+)?$/.test(trimmed)) throw new Error("Invalid token amount");
  const [intPart, fracPart = ""] = trimmed.split(".");
  const fracPadded = (fracPart + "0".repeat(decimals)).slice(0, decimals);
  return BigInt(intPart || "0") * 10n ** BigInt(decimals) + BigInt(fracPadded || "0");
}

/** Format integer Omni units as a human string, respecting divisibility (8 decimals). */
export function formatOmniAmount(amount: bigint, divisible: boolean): string {
  if (!divisible) return amount.toString();
  const s = amount.toString().padStart(9, "0");
  const i = s.slice(0, -8);
  const f = s.slice(-8).replace(/0+$/, "");
  return f ? `${i}.${f}` : i;
}

/** Parse an RPC-returned decimal-string amount into raw integer units. */
export function parseOmniAmountDecimal(s: string, divisible: boolean): bigint {
  if (!s) return 0n;
  if (!divisible) return BigInt(s.split(".")[0] || "0");
  return toOmniUnits(s, 8);
}

// ---------- decoder ----------

export type OmniPayload =
  | { kind: "simple_send"; propertyid: number; amount: bigint }
  | { kind: "send_to_many"; propertyid: number; amount: bigint; receivers: { vout: number; amount: bigint }[] }
  | {
      kind: "create_fixed";
      ecosystem: number;
      propertyType: number;
      category: string;
      subcategory: string;
      name: string;
      url: string;
      data: string;
      amount: bigint;
    }
  | {
      kind: "create_managed";
      ecosystem: number;
      propertyType: number;
      category: string;
      subcategory: string;
      name: string;
      url: string;
      data: string;
    }
  | { kind: "grant"; propertyid: number; amount: bigint; memo?: string }
  | { kind: "revoke"; propertyid: number; amount: bigint; memo?: string };

function readCString(body: string, offset: number): { value: string; next: number } {
  let nullPos = -1;
  for (let i = offset; i + 2 <= body.length; i += 2) {
    if (body.slice(i, i + 2) === "00") {
      nullPos = i;
      break;
    }
  }
  if (nullPos < 0) return { value: "", next: body.length };
  const hex = body.slice(offset, nullPos);
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i + 2 <= hex.length; i += 2) {
    bytes[i / 2] = parseInt(hex.slice(i, i + 2), 16);
  }
  let value: string;
  try {
    value = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  } catch {
    value = "";
  }
  return { value, next: nullPos + 2 };
}

/** Decode an Omni payload from a hex-encoded scriptPubKey. Returns null if not Omni. */
export function parseOmniScriptHex(hex: string): OmniPayload | null {
  if (!hex) return null;
  const s = hex.toLowerCase();
  if (!s.startsWith("6a")) return null;
  const markerIdx = s.indexOf("6f6d6e69");
  if (markerIdx < 0) return null;
  const body = s.slice(markerIdx + 8); // past "omni"
  if (body.length < 8) return null;
  const type = parseInt(body.slice(4, 8), 16);

  if (type === 0) {
    if (body.length < 32) return null;
    return {
      kind: "simple_send",
      propertyid: parseInt(body.slice(8, 16), 16),
      amount: BigInt("0x" + body.slice(16, 32)),
    };
  }

  if (type === 7) {
    if (body.length < 18) return null;
    const propertyid = parseInt(body.slice(8, 16), 16);
    const n = parseInt(body.slice(16, 18), 16);
    if (body.length < 18 + n * 18) return null;
    const receivers: { vout: number; amount: bigint }[] = [];
    let total = 0n;
    for (let i = 0; i < n; i++) {
      const off = 18 + i * 18;
      const amount = BigInt("0x" + body.slice(off + 2, off + 18));
      receivers.push({ vout: parseInt(body.slice(off, off + 2), 16), amount });
      total += amount;
    }
    return { kind: "send_to_many", propertyid, amount: total, receivers };
  }

  if (type === 55 || type === 56) {
    if (body.length < 32) return null;
    const propertyid = parseInt(body.slice(8, 16), 16);
    const amount = BigInt("0x" + body.slice(16, 32));
    const memo = readCString(body, 32).value || undefined;
    return type === 55
      ? { kind: "grant", propertyid, amount, memo }
      : { kind: "revoke", propertyid, amount, memo };
  }

  if (type === 50 || type === 54) {
    if (body.length < 8 + 2 + 4 + 8) return null;
    let off = 8;
    const ecosystem = parseInt(body.slice(off, off + 2), 16);
    off += 2;
    const propertyType = parseInt(body.slice(off, off + 4), 16);
    off += 4;
    off += 8; // previousPropertyId
    const category = readCString(body, off);
    off = category.next;
    const subcategory = readCString(body, off);
    off = subcategory.next;
    const name = readCString(body, off);
    off = name.next;
    const url = readCString(body, off);
    off = url.next;
    const data = readCString(body, off);
    off = data.next;
    if (type === 50) {
      if (body.length < off + 16) return null;
      const amount = BigInt("0x" + body.slice(off, off + 16));
      return {
        kind: "create_fixed",
        ecosystem,
        propertyType,
        category: category.value,
        subcategory: subcategory.value,
        name: name.value,
        url: url.value,
        data: data.value,
        amount,
      };
    }
    return {
      kind: "create_managed",
      ecosystem,
      propertyType,
      category: category.value,
      subcategory: subcategory.value,
      name: name.value,
      url: url.value,
      data: data.value,
    };
  }

  return null;
}

// ---------- recipient rules ----------

/**
 * Omni picks the *reference* (recipient) address from the transaction outputs,
 * and its parser only understands legacy P2PKH / P2SH scripts. A bech32
 * (txc1…) output is invisible to it: the TXC tx confirms and the dust lands,
 * but the token transfer is never applied — the tokens stay with the sender or
 * are effectively lost. Token sends must always target a `T…` address.
 */
export function isOmniCompatibleAddress(address: string): boolean {
  return !/^txc1/i.test((address ?? "").trim());
}

export const OMNI_SEGWIT_ERROR =
  "Omni tokens can't be sent to a txc1… (segwit) address — the token layer only reads legacy addresses, so the transfer would not be applied. Ask the recipient for their T… address.";
