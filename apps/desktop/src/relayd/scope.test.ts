import { expect, it } from "vitest";
import { retainedScope } from "../renderer/app/ScopeList";
import { selectSections } from "./reviewEvidence.js";

it("restores only previously shared unchanged sections after a reload", () => {
  const original = { base: "head", diff: "AB", digest: "one", sections: ["A", "B"] };
  const choice = JSON.parse(JSON.stringify(selectSections(original, [0])));
  expect(choice.diff).toBe("A");
  expect(retainedScope(original.sections, choice.sections)).toEqual([0]);
  expect(retainedScope(["B", "A", "A", "C"], choice.sections)).toEqual([1]);
  expect(retainedScope(["changed A", "B"], choice.sections)).toEqual([]);
  expect(retainedScope(["A", "B"], [])).toEqual([]);
  expect(retainedScope(original.sections)).toEqual([0, 1]);
  expect(() => selectSections(original, [])).toThrow();
});
