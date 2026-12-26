import { describe, expect, test } from "bun:test";
import { preparingAfterStop } from "./map-controls";

describe("steps left on screen when a wait stops", () => {
  test("a message that the job's steps explain keeps them", () => {
    expect(preparingAfterStop("job-1", true)).toBe("job-1");
  });

  test("any other message clears them, so it never reads as an older job's", () => {
    expect(preparingAfterStop("job-1", false)).toBeNull();
  });

  test("nothing to keep stays nothing", () => {
    expect(preparingAfterStop(null, true)).toBeNull();
    expect(preparingAfterStop(null, false)).toBeNull();
  });
});
