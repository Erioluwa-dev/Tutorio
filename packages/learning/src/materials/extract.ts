import { unzipSync } from "fflate";
import { extractText, getDocumentProxy } from "unpdf";

/** Limits that keep one hostile or enormous file from using the server's memory or time. */
export const EXTRACTION_LIMITS = {
  /** PDFs longer than this are refused with a friendly message. */
  maxPdfPages: 150,
  /** word/document.xml larger than this once inflated (a zip bomb guard). */
  maxDocxXmlBytes: 20 * 1024 * 1024,
  /** Extracted text beyond this is cut off, and the upload is marked so the student knows. */
  maxTextChars: 400_000,
  /** Average characters per page below which a PDF counts as scanned and goes to transcription. */
  scannedCharsPerPage: 25,
} as const;

export type ExtractFailure = "unreadable" | "too_long" | "no_text";
interface PdfPage { page: number; text: string }

export type Extraction =
  | { ok: true; text: string; truncated: boolean; pages: PdfPage[] | null }
  | { ok: false; reason: ExtractFailure };

/** Removes control characters, normalises line endings and blank lines. */
export function cleanText(raw: string): string {
  return raw
    .replaceAll("\r\n", "\n")
    .replaceAll("\r", "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function capText(text: string): { text: string; truncated: boolean } {
  return text.length > EXTRACTION_LIMITS.maxTextChars
    ? { text: text.slice(0, EXTRACTION_LIMITS.maxTextChars), truncated: true }
    : { text, truncated: false };
}

// ---------- PDF ----------

/** Text of a PDF. A PDF with (almost) no text layer is reported as `no_text` so the caller can transcribe it. */
export async function extractPdf(bytes: Uint8Array): Promise<Extraction> {
  try {
    // pdf.js takes ownership of the buffer it is given.
    const pdf = await getDocumentProxy(bytes.slice());
    try {
      if (pdf.numPages > EXTRACTION_LIMITS.maxPdfPages) return { ok: false, reason: "too_long" };
      const { text } = await extractText(pdf);
      const cleaned = text.map(cleanText);
      const nonSpaceChars = cleaned.reduce((count, page) => count + page.replace(/\s/g, "").length, 0);
      if (nonSpaceChars < EXTRACTION_LIMITS.scannedCharsPerPage * pdf.numPages) {
        return { ok: false, reason: "no_text" };
      }

      let used = 0;
      let truncated = false;
      const pages = cleaned.map((pageText, i): PdfPage => {
        const separator = used === 0 ? 0 : 2;
        const available = Math.max(0, EXTRACTION_LIMITS.maxTextChars - used - separator);
        const kept = pageText.slice(0, available);
        if (kept.length > 0) used += separator + kept.length;
        if (kept.length < pageText.length) truncated = true;
        return { page: i + 1, text: kept };
      });
      return { ok: true, text: pages.map((page) => page.text).filter(Boolean).join("\n\n"), truncated, pages };
    } finally {
      await pdf.loadingTask.destroy();
    }
  } catch {
    return { ok: false, reason: "unreadable" };
  }
}

// ---------- DOCX ----------

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
    if (body.startsWith("#")) {
      const code = body[1] === "x" || body[1] === "X" ? Number.parseInt(body.slice(2), 16) : Number.parseInt(body.slice(1), 10);
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    }
    return ENTITIES[body.toLowerCase()] ?? whole;
  });
}

const RUN = /<w:t(?:\s[^>/]*)?>([\s\S]*?)<\/w:t>|<\/w:p>|<w:tab\s*\/>|<w:br\s*\/?>|<w:cr\s*\/>|<\/w:tc>/g;

/** Text of the body of a WordprocessingML document: paragraphs, tabs, line breaks and table cells. Deleted text is skipped. */
export function docxXmlToText(xml: string): string {
  let out = "";
  for (const m of xml.matchAll(RUN)) {
    const [token, text] = m;
    if (text !== undefined) out += decodeEntities(text);
    else if (token === "</w:p>" || token.startsWith("<w:br") || token.startsWith("<w:cr")) out += "\n";
    else out += "\t"; // tab or end of a table cell
  }
  return cleanText(out);
}

export function extractDocx(bytes: Uint8Array): Extraction {
  try {
    const files = unzipSync(bytes, {
      filter: (f) => f.name === "word/document.xml" && f.originalSize <= EXTRACTION_LIMITS.maxDocxXmlBytes,
    });
    const xml = files["word/document.xml"];
    if (xml === undefined) return { ok: false, reason: "unreadable" };
    const cleaned = docxXmlToText(new TextDecoder("utf-8").decode(xml));
    if (cleaned.replace(/\s/g, "").length === 0) return { ok: false, reason: "no_text" };
    return { ok: true, ...capText(cleaned), pages: null };
  } catch {
    return { ok: false, reason: "unreadable" };
  }
}
