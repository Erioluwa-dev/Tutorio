/** Image types the clipboard may carry into the materials input; the same three the server re-checks. */
export type PastedImageMime = "image/png" | "image/jpeg" | "image/webp";

const EXTENSION: Record<PastedImageMime, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };

const isPastedMime = (type: string): type is PastedImageMime => type === "image/png" || type === "image/jpeg" || type === "image/webp";

const startsWith = (bytes: Uint8Array, magic: readonly number[]): boolean => bytes.length >= magic.length && magic.every((b, i) => bytes[i] === b);

/**
 * Decides the type of pasted bytes from their content alone (the clipboard's claimed type and the name are never
 * trusted). The upload service sniffs and strips again for every file; this is the cheap early refusal for a paste.
 */
export function checkPastedImageBytes(bytes: Uint8Array): PastedImageMime | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  const tag = (from: number, to: number): string => String.fromCharCode(...bytes.subarray(from, to));
  if (bytes.length >= 12 && tag(0, 4) === "RIFF" && tag(8, 12) === "WEBP") return "image/webp";
  return null;
}

interface ClipboardItemLike {
  kind: string;
  type: string;
  getAsFile(): File | null;
}

let counter = 0;

/** The first pasted picture, renamed so the stored file has a sensible name (the clipboard names every image "image.png"). */
export function pastedImageFile(items: readonly ClipboardItemLike[]): File | null {
  for (const item of items) {
    if (item.kind !== "file" || !isPastedMime(item.type)) continue;
    const file = item.getAsFile();
    if (file === null) continue;
    counter += 1;
    return new File([file], `pasted-image-${String(counter)}.${EXTENSION[item.type]}`, { type: item.type });
  }
  return null;
}
