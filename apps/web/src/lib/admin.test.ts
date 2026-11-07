import { describe, expect, test } from "bun:test";
import { isAdmin } from "./admin";

describe("isAdmin", () => {
  test("matches listed emails case-insensitively and nothing else", () => {
    const env = { ADMIN_EMAILS: " Ada@Example.com , ops@example.com,," };
    expect(isAdmin("ada@example.com", env)).toBe(true);
    expect(isAdmin("OPS@example.com", env)).toBe(true);
    expect(isAdmin("eve@example.com", env)).toBe(false);
    expect(isAdmin("", env)).toBe(false);
    expect(isAdmin(undefined, env)).toBe(false);
  });

  test("nobody is an admin when the variable is missing or empty", () => {
    expect(isAdmin("ada@example.com", {})).toBe(false);
    expect(isAdmin("ada@example.com", { ADMIN_EMAILS: "" })).toBe(false);
  });
});
