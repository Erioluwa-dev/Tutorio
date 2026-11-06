import { unzipSync } from "fflate";

/** The only file types a student can upload (docs/07 "Uploads, photos and voice"). */
export const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
export const ALLOWED_MIME_TYPES = ["application/pdf", DOCX_MIME, "image/png", "image/jpeg", "image/webp", "image/heic"] as const;
export type MaterialMime = (typeof ALLOWED_MIME_TYPES)[number];

export const IMAGE_MIME_TYPES: readonly MaterialMime[] = ["image/png", "image/jpeg", "image/webp", "image/heic"];
export const isImageMime = (mime: MaterialMime): boolean => IMAGE_MIME_TYPES.includes(mime);

const ascii = (bytes: Uint8Array, start: number, end: number): string => String.fromCharCode(...bytes.subarray(start, end));
const startsWith = (bytes: Uint8Array, magic: readonly number[], at = 0): boolean => magic.every((b, i) => bytes[at + i] === b);

const HEIC_BRANDS = new Set(["heic", "heix", "heim", "heis", "hevc", "hevx", "hevm", "hevs"]);
const GENERIC_HEIF_BRANDS = new Set(["mif1", "msf1"]);

function isHeic(bytes: Uint8Array): boolean {
  // ISO base media file: [size:4]["ftyp"][major:4][minor:4][compatible brands:4 each]
  if (bytes.length < 16 || ascii(bytes, 4, 8) !== "ftyp") return false;
  const size = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0);
  const end = Math.min(size >= 16 ? size : 16, bytes.length, 256);
  const major = ascii(bytes, 8, 12);
  const compatible: string[] = [];
  for (let i = 16; i + 4 <= end; i += 4) compatible.push(ascii(bytes, i, i + 4));
  if (HEIC_BRANDS.has(major)) return true;
  // A generic HEIF container is only HEIC when it says so; AVIF and others are not on the allowlist.
  return GENERIC_HEIF_BRANDS.has(major) && compatible.some((b) => HEIC_BRANDS.has(b));
}

/** Entry names of a ZIP archive without inflating anything. Null when it is not a readable ZIP. */
export function zipEntries(bytes: Uint8Array): { name: string; originalSize: number }[] | null {
  const entries: { name: string; originalSize: number }[] = [];
  try {
    unzipSync(bytes, {
      filter: (file) => {
        entries.push({ name: file.name, originalSize: file.originalSize });
        return false;
      },
    });
  } catch {
    return null;
  }
  return entries;
}

/**
 * Decides the type from the content alone. The file name and the browser's claimed type are never consulted, so a
 * renamed file is judged by what it is. Returns null for anything not on the allowlist.
 */
export function sniffMime(bytes: Uint8Array): MaterialMime | null {
  if (bytes.length < 12) return null;
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WEBP") return "image/webp";
  if (isHeic(bytes)) return "image/heic";
  // The PDF header may follow a few bytes of junk; readers accept it anywhere in the first KiB.
  if (ascii(bytes, 0, Math.min(bytes.length, 1024)).includes("%PDF-")) return "application/pdf";
  if (startsWith(bytes, [0x50, 0x4b, 0x03, 0x04])) {
    const names = zipEntries(bytes)?.map((e) => e.name);
    if (names?.includes("[Content_Types].xml") === true && names.includes("word/document.xml")) return DOCX_MIME;
  }
  return null;
}
