import { expect, it } from "vitest";
import { createDraft } from "./drafts";

it("keeps pending file reads and replies with the original group", async () => {
  const a = createDraft(), b = createDraft();
  a.setter("replyTarget")({ id: "1", sender: "user", snippet: "quoted" });
  a.setter("input")("@Developer");
  const attach = a.setter("attachments");
  await Promise.resolve();
  attach([{ name: "a.md", content: "a", size: 1 }]);
  expect(b.read()).toEqual(createDraft().read());
  expect(a.read()).toMatchObject({ input: "@Developer", replyTarget: { id: "1" }, attachments: [{ name: "a.md" }] });
  a.sent(a.read());
  attach([{ name: "late.md", content: "late", size: 4 }]);
  expect(a.read()).toEqual(b.read());
});

it("does not discard a newer direct draft on delayed success", () => {
  const a = createDraft();
  a.setter("input")("first");
  const sent = a.read();
  a.setter("input")("edited");
  a.sent(sent);
  expect(a.read().input).toBe("edited");
});

it("keeps explicit originals and history choices local to one draft and clears them after send",()=>{
  const a = createDraft(), b = createDraft();
  a.setter("fresh")(true);
  a.setter("delivery")({id:"approved",leader:"Lead",label:"报告",createdAt:""});
  expect(b.read().delivery).toBeUndefined();
  expect(b.read().fresh).toBeUndefined();
  const sent = a.read();
  a.sent(sent);
  expect(a.read()).toEqual(b.read());
});
