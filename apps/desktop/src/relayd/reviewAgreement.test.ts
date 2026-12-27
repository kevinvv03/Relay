import { expect, it } from "vitest";
import { nextPosition, parsePosition, type Agreement, type Position } from "./reviewAgreement.js";

const state: Agreement = { version: "abc", issues:["B1","B2"], exchanges:[] };
const dev: Position[] = [
  {id:"B1",decision:"repair",evidence:"app.ts:7, limit is excluded",plan:"use inclusive comparison"},
  {id:"B2",decision:"dispute",evidence:"app.ts:3 already guards null",plan:"retain guard"},
];
const review: Position[] = [
  {id:"B1",decision:"accept",evidence:"reproduced at the boundary"},
  {id:"B2",decision:"withdraw",evidence:"verified null returns early"},
];

it("requires independent confirmation of both fixes and withdrawals", () => {
  expect(nextPosition({...state,exchanges:[{developer:dev}]})).toEqual({kind:"ask",side:"reviewer"});
  expect(nextPosition({...state,exchanges:[{developer:dev,reviewer:review}]})).toEqual({
    kind:"agreed",repairs:[dev[0]],withdrawn:[review[1]],
  });
  const conflict = {developer:dev,reviewer:[review[0],{...review[1],decision:"accept" as const}]};
  expect(nextPosition({...state,exchanges:[conflict]})).toEqual({kind:"ask", side:"developer"});
  expect(nextPosition({...state,exchanges:[conflict,conflict]}).kind).toBe("pause");
});

it("validates and orders plain and fenced responses against the authorized snapshot", () => {
  const plain = JSON.stringify({version:"abc",items:[dev[1],dev[0]]});
  expect(parsePosition(plain,"developer",state)).toEqual(dev);
  expect(parsePosition("```json\n"+plain+"\n```","developer",state)).toEqual(dev);
  expect(parsePosition(plain + plain,"developer",state)).toBeNull();
  expect(parsePosition(JSON.stringify({version:"abc",items:review}),"developer",state)).toBeNull();
});

it("rechecks a saved exchange before asking for confirmation or acting on an agreement", () => {
  for (const bad of [{plan:"DONE"}, {evidence:"PASS\u3164"}]) {
    const developer = [{...dev[0],...bad},dev[1]];
    expect(nextPosition({...state,exchanges:[{developer}]}).kind).toBe("pause");
    expect(nextPosition({...state,exchanges:[{developer,reviewer:review}]}).kind).toBe("pause");
  }
  for (const i of [0,1]) {
    const reviewer = review.map((v,j) => i === j ? {...v,evidence:"PASS"} : v);
    expect(nextPosition({...state,exchanges:[{developer:dev,reviewer}]}).kind).toBe("pause");
  }
});

it.each([
  ["stale",{version:"old",items:dev}],
  ["missing",{version:"abc",items:[dev[0]]}],
  ["duplicate",{version:"abc",items:[dev[0],dev[0]]}],
  ["foreign",{version:"abc",items:[dev[0],{...dev[1],id:"B3"}]}],
  ["attitude",{version:"abc",items:[dev[0],{...dev[1],evidence:"同意"}]}],
  ["empty plan",{version:"abc",items:[dev[0],{...dev[1],plan:" "}]}],
  ["placeholder evidence",{version:"abc",items:[dev[0],{...dev[1],evidence:"具体依据"}]}],
  ["placeholder plan",{version:"abc",items:[dev[0],{...dev[1],plan:"具体处理方式和验证方法"}]}],
  ["self-close",{version:"abc",items:[dev[0],{...dev[1],decision:"withdraw"}]}],
  ["ambiguous",{version:"abc",items:dev,approved:true}],
])("rejects a %s response", (_,payload)=>{
  expect(parsePosition(JSON.stringify(payload),"developer",state)).toBeNull();
});
