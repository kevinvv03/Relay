import { expect, it } from "vitest";
import { GROUP_MESSAGE_BYTES, parseMentions, teamDelivery, unknownMention } from "./mentions.js";
import { findMentionQuery, groupMessageText } from "../renderer/app/chatUtils.js";

const members = ["甲", "乙", "甲 乙"].map((displayName,i) => ({displayName,id:String(i)}));

it("matches adjacent Chinese mentions, checks every name and keeps questions read-only", () => {
  for (const separator of ["，","、","；",","," "]) {
    const content = "@甲" + separator + "@乙 请讨论并达成一致";
    expect(parseMentions(content,members)).toEqual(members.slice(0,2));
    expect(teamDelivery(content,members).discussion).toBe(true);
    expect(findMentionQuery(content,5)).toMatchObject({query:"乙"});
    expect(teamDelivery("/讨论 @甲" + separator + "@丙 请评估",members).targets).toEqual([]);
  }
  expect(parseMentions("@甲 乙 提问",members)).toEqual([members[2]]);
  expect(unknownMention("@甲，@丙 任务",members)).toBe("@丙");
  expect(unknownMention("> @旧\n`@旧` u@a.com @org/project\n~~~\n@旧\n~~~",members)).toBe("");
});

it("measures the final UTF-8 message including attachment markup and quotes", () => {
  const compose = (content:string) => groupMessageText("你好", {sender:"甲",snippet:"引用"},[{name:"a.md",content}]);
  expect(Buffer.byteLength(compose("字".repeat(3000)))).toBeGreaterThan(GROUP_MESSAGE_BYTES);
  expect(Buffer.byteLength(compose("a".repeat(GROUP_MESSAGE_BYTES - Buffer.byteLength(compose("")))))).toBe(GROUP_MESSAGE_BYTES);
});
