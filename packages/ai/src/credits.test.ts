import { describe, expect, test } from "bun:test";
import { TIER_CREDIT_WEIGHT, creditsFor } from "./config";

describe("tier credit weights", () => {
  test("fast 1, standard 4, reasoning 12", () => {
    expect(TIER_CREDIT_WEIGHT.fast).toBe(1);
    expect(TIER_CREDIT_WEIGHT.standard).toBe(4);
    expect(TIER_CREDIT_WEIGHT.reasoning).toBe(12);
  });

  test("credits = ceil(tokens / 1000 * weight)", () => {
    expect(creditsFor("fast", 1_000)).toBe(1);
    expect(creditsFor("standard", 1_000)).toBe(4);
    expect(creditsFor("reasoning", 1_000)).toBe(12);
    expect(creditsFor("standard", 2_500)).toBe(10);
    expect(creditsFor("reasoning", 2_500)).toBe(30);
  });

  test("rounds up, so any real use costs at least 1 credit", () => {
    expect(creditsFor("fast", 1)).toBe(1);
    expect(creditsFor("fast", 1_001)).toBe(2);
    expect(creditsFor("standard", 250)).toBe(1);
    expect(creditsFor("standard", 251)).toBe(2);
  });

  test("no tokens cost nothing; bad counts are refused", () => {
    expect(creditsFor("reasoning", 0)).toBe(0);
    expect(() => creditsFor("fast", -1)).toThrow();
    expect(() => creditsFor("fast", Number.NaN)).toThrow();
    expect(() => creditsFor("fast", Number.POSITIVE_INFINITY)).toThrow();
  });

  test("the verifier tier is priced too, because checking is part of the job's price", () => {
    expect(creditsFor("verifier", 1_000)).toBe(TIER_CREDIT_WEIGHT.verifier);
    expect(TIER_CREDIT_WEIGHT.verifier).toBeGreaterThan(0);
  });
});
