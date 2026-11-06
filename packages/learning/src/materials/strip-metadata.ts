import type { MaterialMime } from "./sniff";

/** Thrown when an image cannot be parsed well enough to remove its metadata safely. The upload is then refused. */
export class MetadataStripError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MetadataStripError";
  }
}

const fail = (what: string): never => {
  throw new MetadataStripError(`malformed ${what}`);
};

const ascii = (b: Uint8Array, start: number, end: number): string => String.fromCharCode(...b.subarray(start, end));
const concat = (parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};
const view = (b: Uint8Array): DataView => new DataView(b.buffer, b.byteOffset, b.byteLength);

// ---------- JPEG ----------

/** Segments kept besides the image data: JFIF (APP0), ICC colour profile (APP2), Adobe colour transform (APP14). */
function keepJpegSegment(marker: number, body: Uint8Array): boolean {
  if (marker === 0xe0 || marker === 0xee) return true;
  if (marker === 0xe2) return ascii(body, 0, Math.min(12, body.length)) === "ICC_PROFILE\0";
  // APP1 (EXIF, XMP), APP3-13 (Photoshop, IPTC, ...), APP15, COM and everything else is dropped.
  return !(marker === 0xe1 || (marker >= 0xe3 && marker <= 0xed) || marker === 0xef || marker === 0xfe);
}

export function stripJpeg(input: Uint8Array): Uint8Array {
  if (input[0] !== 0xff || input[1] !== 0xd8) fail("JPEG");
  const out: Uint8Array[] = [input.subarray(0, 2)];
  let i = 2;
  for (;;) {
    while (input[i] === 0xff && input[i + 1] === 0xff) i++; // fill bytes
    if (input[i] !== 0xff || i + 1 >= input.length) fail("JPEG");
    const marker = input[i + 1] ?? 0;
    if (marker === 0xd9) {
      out.push(input.subarray(i, i + 2));
      return concat(out); // anything after EOI (appended data, embedded previews) is dropped
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      out.push(input.subarray(i, i + 2));
      i += 2;
      continue;
    }
    if (i + 4 > input.length) fail("JPEG");
    const length = view(input).getUint16(i + 2);
    const end = i + 2 + length;
    if (length < 2 || end > input.length) fail("JPEG");
    if (keepJpegSegment(marker, input.subarray(i + 4, end))) out.push(input.subarray(i, end));
    i = end;
    if (marker === 0xda) {
      // Entropy-coded data: runs until the next marker that is not a stuffed 0xFF00 or a restart marker.
      const dataStart = i;
      while (i + 1 < input.length) {
        if (input[i] === 0xff) {
          const next = input[i + 1] ?? 0;
          if (next === 0x00 || (next >= 0xd0 && next <= 0xd7) || next === 0xff) {
            i += next === 0xff ? 1 : 2;
            continue;
          }
          break;
        }
        i++;
      }
      if (i + 1 >= input.length) fail("JPEG");
      out.push(input.subarray(dataStart, i));
    }
  }
}

// ---------- PNG ----------

const PNG_KEEP = new Set(["IHDR", "PLTE", "IDAT", "IEND", "tRNS", "gAMA", "cHRM", "sRGB", "iCCP", "sBIT", "bKGD", "hIST", "pHYs", "sPLT", "acTL", "fcTL", "fdAT"]);

export function stripPng(input: Uint8Array): Uint8Array {
  const out: Uint8Array[] = [input.subarray(0, 8)];
  let i = 8;
  while (i + 12 <= input.length) {
    const length = view(input).getUint32(i);
    const end = i + 12 + length;
    if (end > input.length) fail("PNG");
    const type = ascii(input, i + 4, i + 8);
    // tEXt, zTXt, iTXt (free text, XMP), eXIf, tIME and unknown ancillary chunks are dropped.
    if (PNG_KEEP.has(type)) out.push(input.subarray(i, end));
    i = end;
    if (type === "IEND") return concat(out);
  }
  return fail("PNG");
}

// ---------- WebP ----------

const WEBP_KEEP = new Set(["VP8 ", "VP8L", "VP8X", "ALPH", "ANIM", "ANMF", "ICCP"]);

export function stripWebp(input: Uint8Array): Uint8Array {
  if (input.length < 12) fail("WebP");
  const declared = view(input).getUint32(4, true) + 8;
  const limit = Math.min(declared, input.length);
  const chunks: Uint8Array[] = [];
  let i = 12;
  while (i + 8 <= limit) {
    const size = view(input).getUint32(i + 4, true);
    const end = i + 8 + size + (size % 2);
    if (i + 8 + size > limit) fail("WebP");
    const type = ascii(input, i, i + 4);
    if (WEBP_KEEP.has(type)) {
      const chunk = input.slice(i, Math.min(end, limit));
      if (type === "VP8X" && chunk.length >= 9) chunk[8] = (chunk[8] ?? 0) & ~0x0c; // clear the EXIF and XMP flags
      chunks.push(chunk);
    }
    i = end;
  }
  const body = concat(chunks);
  const header = new Uint8Array(12);
  header.set(input.subarray(0, 4), 0);
  view(header).setUint32(4, 4 + body.length, true);
  header.set(input.subarray(8, 12), 8);
  return concat([header, body]);
}

// ---------- HEIC (ISO base media file format) ----------

interface Box {
  type: string;
  /** Offset of the box start (size field). */
  start: number;
  /** Offset of the payload (after size/type, and after the 64-bit size if present). */
  payload: number;
  end: number;
}

function boxes(b: Uint8Array, from: number, to: number): Box[] {
  const out: Box[] = [];
  let i = from;
  while (i + 8 <= to) {
    const dv = view(b);
    let size = dv.getUint32(i);
    let payload = i + 8;
    if (size === 1) {
      if (i + 16 > to) fail("HEIC");
      const big = dv.getBigUint64(i + 8);
      if (big > BigInt(Number.MAX_SAFE_INTEGER)) fail("HEIC");
      size = Number(big);
      payload = i + 16;
    } else if (size === 0) {
      size = to - i;
    }
    const end = i + size;
    if (size < payload - i || end > to) fail("HEIC");
    out.push({ type: ascii(b, i + 4, i + 8), start: i, payload, end });
    i = end;
  }
  return out;
}

const XMP_UUID = [0xbe, 0x7a, 0xcf, 0xcb, 0x97, 0xa9, 0x42, 0xe8, 0x9c, 0x71, 0x99, 0x94, 0x91, 0xe3, 0xaf, 0xac];

/**
 * Overwrites the EXIF and XMP payloads of a HEIC file with zeros. File size and every offset stay the same, so the
 * image still decodes; only the metadata is gone. Refuses files whose item tables it cannot read.
 */
export function stripHeic(input: Uint8Array): Uint8Array {
  const out = input.slice();
  const dv = view(out);
  const top = boxes(out, 0, out.length);
  const meta = top.find((x) => x.type === "meta");
  if (meta === undefined) return fail("HEIC");
  const inner = boxes(out, meta.payload + 4, meta.end); // meta is a full box: 4 bytes of version and flags
  const iinf = inner.find((x) => x.type === "iinf");
  const iloc = inner.find((x) => x.type === "iloc");
  const idat = inner.find((x) => x.type === "idat");
  if (iinf === undefined || iloc === undefined) return fail("HEIC");

  // Which items are metadata: type 'Exif', or a 'mime' item holding XMP.
  const metadataItems = new Set<number>();
  const iinfVersion = out[iinf.payload] ?? 0;
  const countAt = iinf.payload + 4;
  const entriesFrom = countAt + (iinfVersion === 0 ? 2 : 4);
  for (const infe of boxes(out, entriesFrom, iinf.end)) {
    if (infe.type !== "infe") continue;
    const version = out[infe.payload] ?? 0;
    if (version < 2) continue;
    const idSize = version === 3 ? 4 : 2;
    const id = idSize === 4 ? dv.getUint32(infe.payload + 4) : dv.getUint16(infe.payload + 4);
    const typeAt = infe.payload + 4 + idSize + 2;
    const type = ascii(out, typeAt, typeAt + 4);
    if (type === "Exif") {
      metadataItems.add(id);
    } else if (type === "mime") {
      // item_name\0 content_type\0
      let p = typeAt + 4;
      while (p < infe.end && out[p] !== 0) p++;
      let q = p + 1;
      while (q < infe.end && out[q] !== 0) q++;
      const contentType = ascii(out, p + 1, q).toLowerCase();
      if (contentType.includes("xml") || contentType.includes("xmp")) metadataItems.add(id);
    }
  }

  // Zero their extents, located through iloc.
  const version = out[iloc.payload] ?? 0;
  let p = iloc.payload + 4;
  const sizes1 = out[p++] ?? 0;
  const sizes2 = out[p++] ?? 0;
  const offsetSize = sizes1 >> 4;
  const lengthSize = sizes1 & 0x0f;
  const baseOffsetSize = sizes2 >> 4;
  const indexSize = version === 1 || version === 2 ? sizes2 & 0x0f : 0;
  const readUint = (size: number): number => {
    if (size === 0) return 0;
    if (size !== 4 && size !== 8) return fail("HEIC");
    const v = size === 4 ? BigInt(dv.getUint32(p)) : dv.getBigUint64(p);
    p += size;
    if (v > BigInt(Number.MAX_SAFE_INTEGER)) fail("HEIC");
    return Number(v);
  };
  const itemCount = version < 2 ? dv.getUint16(p) : dv.getUint32(p);
  p += version < 2 ? 2 : 4;
  for (let n = 0; n < itemCount; n++) {
    if (p + 8 > iloc.end) fail("HEIC");
    const itemId = version < 2 ? dv.getUint16(p) : dv.getUint32(p);
    p += version < 2 ? 2 : 4;
    let method = 0;
    if (version === 1 || version === 2) {
      method = dv.getUint16(p) & 0x0f;
      p += 2;
    }
    p += 2; // data_reference_index
    const base = readUint(baseOffsetSize);
    const extentCount = dv.getUint16(p);
    p += 2;
    for (let e = 0; e < extentCount; e++) {
      if (indexSize > 0) readUint(indexSize);
      const offset = readUint(offsetSize);
      const length = readUint(lengthSize);
      if (!metadataItems.has(itemId) || length === 0) continue;
      let from: number;
      if (method === 0) from = base + offset;
      else if (method === 1 && idat !== undefined) from = idat.payload + base + offset;
      else return fail("HEIC");
      if (from + length > out.length) fail("HEIC");
      out.fill(0, from, from + length);
    }
  }

  // XMP can also sit in a top-level uuid box.
  for (const box of top) {
    if (box.type === "uuid" && XMP_UUID.every((byte, i) => out[box.payload + i] === byte)) out.fill(0, box.payload + 16, box.end);
  }
  return out;
}

/** Removes EXIF (including GPS location), XMP, IPTC and text comments from an image. Throws if it cannot do so safely. */
export function stripImageMetadata(bytes: Uint8Array, mime: MaterialMime): Uint8Array {
  switch (mime) {
    case "image/jpeg":
      return stripJpeg(bytes);
    case "image/png":
      return stripPng(bytes);
    case "image/webp":
      return stripWebp(bytes);
    case "image/heic":
      return stripHeic(bytes);
    default:
      return bytes;
  }
}
