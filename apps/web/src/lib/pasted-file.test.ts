import { describe, expect, test } from "bun:test";
import { checkPastedImageBytes, pastedImageFile } from "./pasted-file";

const bytes = (...parts: (number[] | string)[]): Uint8Array =>
  Uint8Array.from(parts.flatMap((p) => (typeof p === "string" ? Array.from(p, (c) => c.charCodeAt(0)) : p)));

// Fixture bytes: real magic numbers followed by an EXIF-looking tail. Stripping is the service's job and is tested in packages/learning.
const PNG = bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], "IHDR....");
const JPEG = bytes([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x10], "Exif\0\0GPS-SECRET");
const WEBP = bytes("RIFF", [0, 0, 0, 0], "WEBPVP8 ");

describe("checkPastedImageBytes", () => {
  test("accepts PNG, JPEG and WebP by magic bytes", () => {
    expect(checkPastedImageBytes(PNG)).toBe("image/png");
    expect(checkPastedImageBytes(JPEG)).toBe("image/jpeg");
    expect(checkPastedImageBytes(WEBP)).toBe("image/webp");
  });

  test("rejects other content, even when the file claims to be an image", () => {
    expect(checkPastedImageBytes(bytes("%PDF-1.7 not an image"))).toBeNull();
    expect(checkPastedImageBytes(bytes("<svg onload=alert(1)></svg>"))).toBeNull();
    expect(checkPastedImageBytes(bytes("PNG"))).toBeNull();
    expect(checkPastedImageBytes(new Uint8Array())).toBeNull();
  });
});

describe("pastedImageFile", () => {
  const item = (type: string, kind = "file") => ({ kind, type, getAsFile: () => new File(["x"], "blob", { type }) });

  test("picks the first image/png|jpeg|webp file and gives it a name with the right extension", () => {
    const file = pastedImageFile([item("text/plain", "string"), item("image/webp")]);
    expect(file?.name).toMatch(/^pasted-image-\d+\.webp$/);
    expect(file?.type).toBe("image/webp");
  });

  test("ignores other types and string items", () => {
    expect(pastedImageFile([item("image/gif"), item("image/png", "string")])).toBeNull();
    expect(pastedImageFile([])).toBeNull();
  });
});
