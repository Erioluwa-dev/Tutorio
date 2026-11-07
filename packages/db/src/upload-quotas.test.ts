import { describe, expect, test } from "bun:test";
import { materialUploadLog, reserveMaterialUpload, reserveWorkingPhoto, user, workingPhotoAttempt } from "./index";
import { createTestDb } from "./testing";

const NOW = new Date("2026-11-07T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

async function setup() {
  const db = await createTestDb();
  for (const id of ["alice", "bob"]) await db.insert(user).values({ id, name: id, email: `${id}@example.com` });
  return db;
}

describe("upload and photo reservations", () => {
  test("concurrent reservations enforce the byte cap as well as the file cap", async () => {
    const db = await setup();
    const limits = { maxFilesPerDay: 10, maxBytesPerDay: 100 };
    const results = await Promise.all(Array.from({ length: 6 }, () => reserveMaterialUpload(db, "alice", 60, limits, NOW)));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await db.select().from(materialUploadLog)).toHaveLength(1);
    expect(await reserveMaterialUpload(db, "bob", 100, limits, NOW)).toBe(true);
    expect(await reserveMaterialUpload(db, "missing", 1, limits, NOW)).toBe(false);
  });

  test("reservations expire exactly at 24 hours and do not depend on telemetry", async () => {
    const db = await setup();
    const limits = { maxFilesPerDay: 1, maxBytesPerDay: 100 };
    expect(await reserveMaterialUpload(db, "alice", 100, limits, NOW)).toBe(true);
    expect(await reserveMaterialUpload(db, "alice", 1, limits, new Date(NOW.getTime() + DAY - 1))).toBe(false);
    expect(await reserveMaterialUpload(db, "alice", 100, limits, new Date(NOW.getTime() + DAY))).toBe(true);
    const photos = await Promise.all(Array.from({ length: 6 }, () => reserveWorkingPhoto(db, "alice", 2, NOW)));
    expect(photos.filter(Boolean)).toHaveLength(2);
    expect(await db.select().from(workingPhotoAttempt)).toHaveLength(2);
    expect(await reserveWorkingPhoto(db, "alice", 2, new Date(NOW.getTime() + DAY - 1))).toBe(false);
    expect(await reserveWorkingPhoto(db, "alice", 2, new Date(NOW.getTime() + DAY))).toBe(true);
    expect(await reserveWorkingPhoto(db, "bob", 1, NOW)).toBe(true);
    expect(await reserveWorkingPhoto(db, "missing", 1, NOW)).toBe(false);
  });
});
