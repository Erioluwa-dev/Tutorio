import { describe, expect, test } from "bun:test";
import { allocateMock, mockReadiness, mockPlan } from "./mock";

describe("mock exam allocation", () => {
  test("uses weighted largest remainder and handles zero weights", () => {
    const items = [
      { questionId:"a1", conceptId:"a", marks:1 }, { questionId:"a2", conceptId:"a", marks:1 },
      { questionId:"b1", conceptId:"b", marks:1 }, { questionId:"c1", conceptId:"c", marks:1 },
    ];
    expect(allocateMock([{conceptId:"a",weight:0.6},{conceptId:"b",weight:0.3},{conceptId:"c",weight:0.1}],items,4).map(i=>i.questionId)).toEqual(["a1","a2","b1","c1"]);
    expect(allocateMock([{conceptId:"a",weight:2},{conceptId:"b",weight:0}],items.filter(i=>i.conceptId!=="c"),2).map(i=>i.questionId)).toEqual(["a1","a2"]);
  });
  test("prioritizes unseen items, then the least recently seen", () => {
    const picked=allocateMock([{conceptId:"a",weight:1}],[{questionId:"old",conceptId:"a",marks:1,lastSeenAt:20},{questionId:"new",conceptId:"a",marks:1,lastSeenAt:10},{questionId:"unseen",conceptId:"a",marks:1}],2);
    expect(picked.map(i=>i.questionId)).toEqual(["unseen","new"]);
  });
  test("computes the readiness blend and next mock interval", () => {
    const readiness=mockReadiness([{conceptId:"a",markShare:1,score:1,maxScore:1,mastery:"UNKNOWN"}]);
    expect(readiness.concepts[0]?.readiness).toBeCloseTo(0.6);
    expect(mockPlan([{conceptId:"a",weight:1,readiness:0.6,mastery:"UNKNOWN"}],10).anotherMockInDays).toBe(5);
  });
});
