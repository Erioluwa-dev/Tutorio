import { zipSync, strToU8 } from "fflate";

/** Small files built in code, so no binaries are committed. Only structure matters to the readers under test. */

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
const u32be = (n: number): number[] => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const u32le = (n: number): number[] => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
const u16be = (n: number): number[] => [(n >>> 8) & 255, n & 255];
export const bytesOf = (...parts: (number[] | Uint8Array | string)[]): Uint8Array => {
  const arrays = parts.map((p) => (typeof p === "string" ? enc(p) : Uint8Array.from(p)));
  const out = new Uint8Array(arrays.reduce((n, a) => n + a.length, 0));
  let at = 0;
  for (const a of arrays) {
    out.set(a, at);
    at += a.length;
  }
  return out;
};

export const includesBytes = (haystack: Uint8Array, needle: string): boolean => Buffer.from(haystack).includes(Buffer.from(needle));

// ---------- PDF ----------

const pdfEscape = (s: string): string => s.replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)");

/** One page per entry; an empty string makes a page with no text at all (what a scan looks like to a text reader). */
export function makePdf(pages: string[]): Uint8Array {
  const objects: string[] = [];
  const pageIds = pages.map((_, i) => 4 + i * 2);
  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${String(id)} 0 R`).join(" ")}] /Count ${String(pages.length)} >>`;
  objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";
  pages.forEach((text, i) => {
    const pageId = 4 + i * 2;
    const stream = text === "" ? "" : `BT /F1 12 Tf 72 720 Td (${pdfEscape(text)}) Tj ET`;
    objects[pageId] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${String(pageId + 1)} 0 R >>`;
    objects[pageId + 1] = `<< /Length ${String(stream.length)} >>\nstream\n${stream}\nendstream`;
  });
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (let id = 1; id < objects.length; id++) {
    offsets[id] = out.length;
    out += `${String(id)} 0 obj\n${objects[id] ?? ""}\nendobj\n`;
  }
  const xref = out.length;
  out += `xref\n0 ${String(objects.length)}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id++) out += `${String(offsets[id] ?? 0).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${String(objects.length)} /Root 1 0 R >>\nstartxref\n${String(xref)}\n%%EOF\n`;
  return enc(out);
}

// ---------- DOCX ----------

const xmlEscape = (s: string): string => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export function makeDocx(paragraphs: string[], extraXml = ""): Uint8Array {
  const body = paragraphs.map((p) => `<w:p><w:r><w:t xml:space="preserve">${xmlEscape(p)}</w:t></w:r></w:p>`).join("");
  return zipSync({
    "[Content_Types].xml": strToU8('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'),
    "word/document.xml": strToU8(
      `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}${extraXml}</w:body></w:document>`,
    ),
  });
}

/** A ZIP that is not a Word document (a spreadsheet, say). */
export function makeOtherZip(): Uint8Array {
  return zipSync({ "[Content_Types].xml": strToU8("<Types/>"), "xl/workbook.xml": strToU8("<workbook/>") });
}

// ---------- JPEG ----------

export const SECRET = "GPS-SECRET-52.5200N-13.4050E";

/** Structurally valid JPEG markers carrying an EXIF block with a location, an XMP-ish block, a comment and trailing data. */
export function makeJpeg(): Uint8Array {
  const seg = (marker: number, body: Uint8Array): Uint8Array => bytesOf([0xff, marker], u16be(body.length + 2), body);
  return bytesOf(
    [0xff, 0xd8],
    seg(0xe0, enc("JFIF\0\x01\x01\0\0\x01\0\x01\0\0")),
    seg(0xe1, bytesOf("Exif\0\0", `MM\0*${SECRET}`)),
    seg(0xe1, enc(`http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>${SECRET}</x:xmpmeta>`)),
    seg(0xed, enc(`Photoshop 3.0\0${SECRET}`)),
    seg(0xfe, enc(`comment ${SECRET}`)),
    seg(0xdb, new Uint8Array(65)),
    seg(0xda, bytesOf([1, 1, 0, 0, 63, 0])),
    // entropy data with a stuffed 0xFF00 and a restart marker, which must not be mistaken for a segment
    [0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56],
    [0xff, 0xd9],
    enc(`TRAILER ${SECRET}`),
  );
}

// ---------- PNG ----------

const pngChunk = (type: string, data: Uint8Array): Uint8Array => bytesOf(u32be(data.length), type, data, [0, 0, 0, 0]);

/** `pixels` only changes the image data, so two calls with different values are two different pictures. */
export function makePng(pixels = "pixels"): Uint8Array {
  return bytesOf(
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    pngChunk("IHDR", bytesOf(u32be(1), u32be(1), [8, 2, 0, 0, 0])),
    pngChunk("tEXt", enc(`Comment\0${SECRET}`)),
    pngChunk("eXIf", enc(`MM\0*${SECRET}`)),
    pngChunk("iTXt", enc(`XML:com.adobe.xmp\0\0\0\0\0${SECRET}`)),
    pngChunk("pHYs", bytesOf(u32be(2835), u32be(2835), [1])),
    pngChunk("IDAT", enc(pixels)),
    pngChunk("IEND", new Uint8Array(0)),
  );
}

// ---------- WebP ----------

const webpChunk = (type: string, data: Uint8Array): Uint8Array => bytesOf(type, u32le(data.length), data, data.length % 2 === 1 ? [0] : []);

export function makeWebp(): Uint8Array {
  const body = bytesOf(
    "WEBP",
    webpChunk("VP8X", bytesOf([0x0c], [0, 0, 0], [0, 0, 0], [0, 0, 0])),
    webpChunk("VP8 ", enc("pixels!")),
    webpChunk("EXIF", enc(`MM\0*${SECRET}`)),
    webpChunk("XMP ", enc(`<x:xmpmeta>${SECRET}</x:xmpmeta>`)),
  );
  return bytesOf("RIFF", u32le(body.length), body);
}

// ---------- HEIC ----------

const box = (type: string, ...payload: (number[] | Uint8Array | string)[]): Uint8Array => {
  const body = bytesOf(...payload);
  return bytesOf(u32be(body.length + 8), type, body);
};

/** ftyp + meta (iinf with an image item and an Exif item, iloc pointing into mdat) + mdat holding the pixels and an EXIF block. */
export function makeHeic(): Uint8Array {
  const image = enc("HEVC-PIXELS");
  const exif = enc(`Exif\0\0MM\0*${SECRET}`);
  const ftyp = box("ftyp", "heic", u32be(0), "mif1", "heic");
  const infe = (id: number, type: string): Uint8Array => box("infe", [2, 0, 0, 0], u16be(id), u16be(0), type, [0]);
  const iinf = box("iinf", [0, 0, 0, 0], u16be(2), infe(1, "hvc1"), infe(2, "Exif"));
  const iloc = (imageAt: number, exifAt: number): Uint8Array =>
    box(
      "iloc",
      [0, 0, 0, 0],
      [0x44, 0x00],
      u16be(2),
      u16be(1), u16be(0), u16be(1), u32be(imageAt), u32be(image.length),
      u16be(2), u16be(0), u16be(1), u32be(exifAt), u32be(exif.length),
    );
  const metaSize = box("meta", [0, 0, 0, 0], iinf, iloc(0, 0)).length;
  const mdatStart = ftyp.length + metaSize + 8;
  const meta = box("meta", [0, 0, 0, 0], iinf, iloc(mdatStart, mdatStart + image.length));
  return bytesOf(ftyp, meta, box("mdat", image, exif));
}

export const HEIC_EXIF_MARKER = SECRET;
