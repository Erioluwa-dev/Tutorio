// P-003: writes the app icons in public/icons as plain PNGs (no image library needed): a white "T" on the accent blue.
// Run with `bun scripts/generate-icons.ts` from apps/web. The maskable icon keeps the mark inside the 80% safe zone.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { deflateSync } from "node:zlib";

const BG = [0x20, 0x47, 0xff] as const;
const FG = [0xff, 0xff, 0xff] as const;

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const byte of buf) c = (CRC_TABLE[(c ^ byte) & 0xff] ?? 0) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/** `scale` is the share of the icon the mark spans: 0.6 for a plain icon, 0.45 for a maskable one. */
export function iconPng(size: number, scale: number): Buffer {
  const mark = size * scale;
  const left = (size - mark) / 2;
  const top = (size - mark) / 2;
  const bar = mark * 0.24;
  const inT = (x: number, y: number): boolean => {
    const u = x - left;
    const v = y - top;
    if (u < 0 || v < 0 || u >= mark || v >= mark) return false;
    return v < bar || Math.abs(u - mark / 2) < bar / 2;
  };
  const raw = Buffer.alloc((size * 3 + 1) * size);
  for (let y = 0; y < size; y++) {
    const row = y * (size * 3 + 1);
    raw[row] = 0;
    for (let x = 0; x < size; x++) {
      const [r, g, b] = inT(x + 0.5, y + 0.5) ? FG : BG;
      raw[row + 1 + x * 3] = r;
      raw[row + 2 + x * 3] = g;
      raw[row + 3 + x * 3] = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // truecolour RGB
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([signature, chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

if (import.meta.main) {
  const dir = path.join(import.meta.dir, "../public/icons");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "icon-192.png"), iconPng(192, 0.6));
  writeFileSync(path.join(dir, "icon-512.png"), iconPng(512, 0.6));
  writeFileSync(path.join(dir, "icon-maskable-512.png"), iconPng(512, 0.45));
  writeFileSync(path.join(dir, "apple-touch-icon.png"), iconPng(180, 0.6));
  console.log("Wrote icons to " + dir);
}
