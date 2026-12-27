import { test } from "node:test";
import assert from "node:assert/strict";
import { mentionedMembers } from "../src/services/mentions.ts";

test("mobile targets follow authored mentions in order with no prefix matches",()=>{
  const roster = ["Dev","Developer","Dev Ops","甲"].map(displayName=>({displayName}));
  const names = input=>mentionedMembers(input,roster).map(m=>m.displayName);
  assert.deepEqual(names("请@甲，@Developer @Dev Ops、@甲"),["甲","Developer","Dev Ops"]);
  assert.deepEqual(names("mail@Dev @Dev/pkg @DevX @Dev: please review"),["Dev"]);
  assert.deepEqual(names("> @甲\n~~~ts\n@Developer\n~~~\n\x60@Dev\x60"),[]);
  assert.deepEqual(names("mail@Dev @Dev/pkg @DevX"),[]);
});
