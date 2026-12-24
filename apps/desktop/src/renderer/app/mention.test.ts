import { describe, expect, it } from "vitest";
import { applyMention, findMentionQuery } from "./GroupChat";

describe("@mention autocomplete helpers", () => {
  it("detects @ query at start or after whitespace and ignores emails", () => {
    expect(findMentionQuery("@", 1)).toEqual({ start: 0, end: 1, query: "" });
    expect(findMentionQuery("@dev", 4)).toEqual({ start: 0, end: 4, query: "dev" });
    expect(findMentionQuery("请帮我看下 @审", 8)).toEqual({
      start: 6,
      end: 8,
      query: "审",
    });
    expect(findMentionQuery("foo@bar.com", 11)).toBeNull();
    expect(findMentionQuery("hello world", 11)).toBeNull();
  });

  it("replaces only the active @token and keeps trailing text", () => {
    const text = "请 @开 修复这个 bug";
    const range = findMentionQuery(text, 4)!;
    const out = applyMention(text, range, "开发者");
    expect(out.nextText).toBe("请 @开发者  修复这个 bug");
    expect(out.nextCaret).toBe(7);
  });
});
