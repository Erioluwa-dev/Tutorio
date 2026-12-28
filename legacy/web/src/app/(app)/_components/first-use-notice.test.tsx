import { describe, expect, test } from "bun:test";
import { AI_NOTICE_STORAGE_KEY, readDismissed, writeDismissed } from "./first-use-notice";

describe("first-use notice storage", () => {
  test("is not dismissed until it has been written, and then stays dismissed", () => {
    const data = new Map<string, string>();
    const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
    expect(readDismissed(storage)).toBe(false);
    writeDismissed(storage);
    expect(data.get(AI_NOTICE_STORAGE_KEY)).toBe("1");
    expect(readDismissed(storage)).toBe(true);
  });

  test("the page still renders when storage is missing or throws", () => {
    const blocked = {
      getItem: (): string | null => {
        throw new Error("blocked");
      },
      setItem: (): void => {
        throw new Error("blocked");
      },
    };
    expect(readDismissed(undefined)).toBe(false);
    expect(readDismissed(blocked)).toBe(false);
    expect(() => {
      writeDismissed(blocked);
      writeDismissed(undefined);
    }).not.toThrow();
  });
});
