import { describe, expect, test } from "bun:test";
import { chunkText, CHUNK_LIMITS } from "./chunk";
import { cleanText, docxXmlToText, extractDocx, extractPdf } from "./extract";
import { bytesOf, includesBytes, makeDocx, makeHeic, makeJpeg, makeOtherZip, makePdf, makePng, makeWebp, SECRET } from "./fixtures";
import { DOCX_MIME, sniffMime } from "./sniff";
import { MetadataStripError, stripHeic, stripImageMetadata, stripJpeg, stripPng, stripWebp } from "./strip-metadata";

describe("content sniffing", () => {
  test("recognises every allowlisted type from its bytes", () => {
    expect(sniffMime(makePdf(["hello"]))).toBe("application/pdf");
    expect(sniffMime(makeDocx(["hello"]))).toBe(DOCX_MIME);
    expect(sniffMime(makePng())).toBe("image/png");
    expect(sniffMime(makeJpeg())).toBe("image/jpeg");
    expect(sniffMime(makeWebp())).toBe("image/webp");
    expect(sniffMime(makeHeic())).toBe("image/heic");
  });

  test("a renamed file is judged by what it is, not by its name", () => {
    // The caller never passes a name: the same PNG bytes are a PNG whether they were called notes.pdf or photo.png.
    expect(sniffMime(makePng())).toBe("image/png");
    // A script or text file named like a PDF is not a PDF.
    expect(sniffMime(bytesOf("#!/bin/sh\necho hello, this was uploaded as notes.pdf\n"))).toBeNull();
    // A Windows executable renamed to .docx.
    expect(sniffMime(bytesOf("MZ", new Array<number>(64).fill(0), "This program cannot be run in DOS mode"))).toBeNull();
    // HTML renamed to .jpg.
    expect(sniffMime(bytesOf("<html><script>alert(1)</script></html>"))).toBeNull();
  });

  test("a ZIP that is not a Word document is rejected, as is a truncated one", () => {
    expect(sniffMime(makeOtherZip())).toBeNull();
    expect(sniffMime(makeDocx(["hello"]).subarray(0, 40))).toBeNull();
  });

  test("other HEIF-family and image formats are not on the allowlist", () => {
    const avif = bytesOf([0, 0, 0, 24], "ftyp", "avif", [0, 0, 0, 0], "mif1", "avif");
    expect(sniffMime(avif)).toBeNull();
    expect(sniffMime(bytesOf("GIF89a", new Array<number>(20).fill(0)))).toBeNull();
    expect(sniffMime(bytesOf("BM", new Array<number>(30).fill(0)))).toBeNull();
  });

  test("tiny and empty inputs are rejected", () => {
    expect(sniffMime(new Uint8Array(0))).toBeNull();
    expect(sniffMime(bytesOf("%PDF"))).toBeNull();
  });
});

describe("metadata stripping", () => {
  test("JPEG: EXIF with location, XMP, Photoshop data, comments and trailing data are removed; the image and JFIF stay", () => {
    const input = makeJpeg();
    expect(includesBytes(input, SECRET)).toBe(true);
    const out = stripJpeg(input);
    expect(includesBytes(out, SECRET)).toBe(false);
    expect(includesBytes(out, "Exif")).toBe(false);
    expect(includesBytes(out, "JFIF")).toBe(true);
    // The scan data, including the stuffed 0xFF00 and the restart marker, is intact and the file still ends with EOI.
    expect(Array.from(out.subarray(out.length - 9))).toEqual([0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56, 0xff, 0xd9]);
    expect(sniffMime(out)).toBe("image/jpeg");
  });

  test("PNG: text, XMP and EXIF chunks are removed; the pixel data stays", () => {
    const out = stripPng(makePng());
    expect(includesBytes(out, SECRET)).toBe(false);
    for (const gone of ["tEXt", "eXIf", "iTXt"]) expect(includesBytes(out, gone)).toBe(false);
    for (const kept of ["IHDR", "pHYs", "IDAT", "IEND", "pixels"]) expect(includesBytes(out, kept)).toBe(true);
  });

  test("WebP: EXIF and XMP chunks and their header flags are removed", () => {
    const input = makeWebp();
    const out = stripWebp(input);
    expect(includesBytes(out, SECRET)).toBe(false);
    expect(includesBytes(out, "EXIF")).toBe(false);
    expect(includesBytes(out, "pixels!")).toBe(true);
    const flags = out[20] ?? 255; // RIFF(12) + "VP8X" + size(4) = payload start
    expect(flags & 0x0c).toBe(0);
    // The RIFF size matches the new length.
    expect(new DataView(out.buffer, out.byteOffset).getUint32(4, true)).toBe(out.length - 8);
  });

  test("HEIC: the EXIF item's bytes are zeroed in place, and the image bytes and file size are untouched", () => {
    const input = makeHeic();
    expect(includesBytes(input, SECRET)).toBe(true);
    const out = stripHeic(input);
    expect(out.length).toBe(input.length);
    expect(includesBytes(out, SECRET)).toBe(false);
    expect(includesBytes(out, "HEVC-PIXELS")).toBe(true);
    expect(sniffMime(out)).toBe("image/heic");
  });

  test("stripImageMetadata picks the right stripper, and malformed images are refused instead of stored with their metadata", () => {
    expect(includesBytes(stripImageMetadata(makeJpeg(), "image/jpeg"), SECRET)).toBe(false);
    expect(includesBytes(stripImageMetadata(makePng(), "image/png"), SECRET)).toBe(false);
    expect(() => stripImageMetadata(makeJpeg().subarray(0, 30), "image/jpeg")).toThrow(MetadataStripError);
    expect(() => stripImageMetadata(makePng().subarray(0, 40), "image/png")).toThrow(MetadataStripError);
    expect(() => stripImageMetadata(bytesOf([0, 0, 0, 24], "ftyp", "heic", [0, 0, 0, 0], "mif1", "heic"), "image/heic")).toThrow(MetadataStripError);
  });
});

describe("text extraction", () => {
  test("PDF with a text layer", async () => {
    const result = await extractPdf(makePdf(["Recursion needs a base case to stop the calls from continuing forever."]));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.text).toContain("base case");
      expect(result.pages).toEqual([{ page: 1, text: result.text }]);
    }
  });

  test("a PDF chunk spans the real page numbers, including a blank page", async () => {
    const first = "Recursion keeps solving smaller versions of the same problem.";
    const last = "A base case stops those calls once the problem is small enough.";
    const result = await extractPdf(makePdf([first, "", last]));
    if (!result.ok) throw new Error(result.reason);
    expect(result.pages).toEqual([{ page: 1, text: first }, { page: 2, text: "" }, { page: 3, text: last }]);
    expect(chunkText(result.text, CHUNK_LIMITS, [
      { page: 1, start: 0, end: first.length },
      { page: 3, start: first.length + 2, end: result.text.length },
    ])).toEqual([{ text: first + "\n\n" + last, pageFrom: 1, pageTo: 3 }]);
  });

  test("a PDF with no text layer (a scan) is reported as no_text so a model can read it", async () => {
    expect(await extractPdf(makePdf(["", ""]))).toEqual({ ok: false, reason: "no_text" });
  });

  test("a PDF over the page limit is refused, and garbage is unreadable", async () => {
    expect(await extractPdf(makePdf(new Array<string>(151).fill("page of text that is long enough to count as text")))).toEqual({ ok: false, reason: "too_long" });
    expect(await extractPdf(bytesOf("%PDF-1.4\nthis is not really a pdf at all"))).toEqual({ ok: false, reason: "unreadable" });
  });

  test("DOCX paragraphs, entities and table cells", () => {
    const result = extractDocx(makeDocx(["First paragraph about stacks & queues.", "Second <paragraph>."]));
    expect(result).toMatchObject({ ok: true, text: "First paragraph about stacks & queues.\nSecond <paragraph>." });
  });

  test("DOCX: tabs, breaks and table cells separate text; deleted text and non-text tags are skipped", () => {
    const xml =
      '<w:p><w:r><w:t>a</w:t><w:tab/><w:t>b</w:t><w:br/><w:t>c</w:t></w:r></w:p>' +
      "<w:tbl><w:tr><w:tc><w:p><w:r><w:t>x</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>y</w:t></w:r></w:p></w:tc></w:tr></w:tbl>" +
      "<w:p><w:del><w:r><w:delText>removed</w:delText></w:r></w:del><w:r><w:t>&#65;&#x42;</w:t></w:r></w:p>";
    const text = docxXmlToText(xml);
    expect(text).toContain("a\tb\nc");
    expect(text).toContain("x");
    expect(text).toContain("AB");
    expect(text).not.toContain("removed");
  });

  test("a DOCX with no text, or that is not really a ZIP, fails cleanly", () => {
    expect(extractDocx(makeDocx([""]))).toEqual({ ok: false, reason: "no_text" });
    expect(extractDocx(bytesOf("PK\x03\x04 not a real archive"))).toEqual({ ok: false, reason: "unreadable" });
  });

  test("a DOCX whose document.xml inflates past the limit is refused without being inflated", () => {
    const big = makeDocx(["x".repeat(30 * 1024 * 1024)]);
    expect(big.length).toBeLessThan(1024 * 1024); // compresses well: this is the zip-bomb shape
    expect(extractDocx(big)).toEqual({ ok: false, reason: "unreadable" });
  });

  test("cleanText removes control characters and collapses blank lines", () => {
    expect(cleanText("a\u0000b\r\n\r\n\r\n\r\nc  \n")).toBe("ab\n\nc");
  });
});

describe("chunking", () => {
  test("paragraphs are grouped up to the target size and never split mid-paragraph when they fit", () => {
    const paragraphs = Array.from({ length: 10 }, (_, i) => `Paragraph ${String(i)}. ${"word ".repeat(100)}`.trim());
    const chunks = chunkText(paragraphs.join("\n\n"));
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect(c.text.length).toBeLessThanOrEqual(CHUNK_LIMITS.maxChars);
    expect(chunks.map((c) => c.text).join("\n\n")).toBe(paragraphs.join("\n\n"));
  });

  test("a huge paragraph is split at sentences, and a run with no spaces is hard-split", () => {
    const sentences = chunkText(Array.from({ length: 80 }, (_, i) => `This is sentence number ${String(i)} of the long paragraph.`).join(" "));
    expect(sentences.length).toBeGreaterThan(1);
    for (const c of sentences) expect(c.text.length).toBeLessThanOrEqual(CHUNK_LIMITS.maxChars);
    const run = chunkText("x".repeat(5000));
    expect(run.length).toBeGreaterThan(2);
    for (const c of run) expect(c.text.length).toBeLessThanOrEqual(CHUNK_LIMITS.maxChars);
  });

  test("the number of chunks is capped, and empty text gives none", () => {
    expect(chunkText(Array.from({ length: 1000 }, () => "y".repeat(1500)).join("\n\n")).length).toBe(CHUNK_LIMITS.maxChunks);
    expect(chunkText("  \n\n  ")).toEqual([]);
  });
});
