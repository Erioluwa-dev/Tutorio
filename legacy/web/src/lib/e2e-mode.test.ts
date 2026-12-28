import { describe, expect, test } from "bun:test";
import { isE2E } from "./e2e-mode";

describe("isE2E", () => {
  test("is on only for the explicit flag without a database URL", () => {
    expect(isE2E({ TUTORIO_E2E_FAKE: "1" })).toBe(true);
    expect(isE2E({ TUTORIO_E2E_FAKE: "1", DATABASE_URL: "" })).toBe(true);
  });

  test("a real deployment can never be put in this mode", () => {
    expect(isE2E({ TUTORIO_E2E_FAKE: "1", DATABASE_URL: "postgres://prod/db" })).toBe(false);
    expect(isE2E({ DATABASE_URL: "postgres://prod/db" })).toBe(false);
    expect(isE2E({})).toBe(false);
    expect(isE2E({ TUTORIO_E2E_FAKE: "true" })).toBe(false);
    expect(isE2E({ TUTORIO_E2E_FAKE: "0" })).toBe(false);
  });

  test("never in a production build, even with no database URL", () => {
    expect(isE2E({ TUTORIO_E2E_FAKE: "1", NODE_ENV: "production" })).toBe(false);
    expect(isE2E({ TUTORIO_E2E_FAKE: "1", DATABASE_URL: "", NODE_ENV: "production" })).toBe(false);
    expect(isE2E({ TUTORIO_E2E_FAKE: "1", NODE_ENV: "development" })).toBe(true);
  });
});
