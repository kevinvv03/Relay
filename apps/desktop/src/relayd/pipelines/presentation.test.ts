import { describe, expect, it } from "vitest";
import { presentationRequest } from "../mentions.js";
import { applyTurn, nextTurn, type TeamWork, startTeam } from "./teamWork.js";

const lead = {id: "1", displayName: "Lead", role: "general"};
const writer = {id: "2", displayName: "Writer", role: "general"};
const team = [writer, lead];
const plan = { summary: "Plan", delegations: [{memberId: writer.id, task: "Opening"}] };
const draft = {claimed: true, pages: [{title: "Title", points: ["One"]}]};
const checks = [{task:1,version:1,status:"pass",evidence:"Opening verified"}];
const approve = {checks, decision: "approve", summary: "OK", title: "Approved", revisions: []};
const note = {task: 1, feedback: "Revise"};
const revise = {checks:[{...checks[0],status:"revise",evidence:"Opening needs sources"}], decision: "revise", summary: "Fix", revisions: [note]};
const initial = () => startTeam(true);
const claim = {claimed:true, reason:"I can draft slides"};
const apply = (s: TeamWork, response: unknown) =>
  applyTurn(s, JSON.stringify(response), [writer], 3, nextTurn(s,"brief",lead,[writer]));

describe("presentation routing", () => {
  it("requires an exact leader immediately after the command and an authored brief", () => {
    expect(presentationRequest("> @Writer\n/ppt @Lead 主题 @Writer", team)).toEqual({leader: lead});
    for (const text of ["/PPT @Missing @Writer 主题", "/PPT @Leader @Lead 主题", "/PPT @Lead", "/PPT 主题"])
      expect(presentationRequest(text, team)?.error).toBeTruthy();
    expect(presentationRequest("/PPT @Lead 主题", [lead])?.error).toBeTruthy();
    for (const text of ["普通 PPT", "/讨论 PPT", "/分工 PPT", "> /PPT @Lead 主题", "`/PPT @Lead 主题`"])
      expect(presentationRequest(text, team)).toBeNull();
  });

  it("does not resolve an ID as the display name of another member", () => {
    const other = {...writer, id:"3", displayName:writer.id};
    expect(() => nextTurn(initial(), "brief", lead, [writer, other])).toThrow("重叠");
    expect(() => nextTurn(initial(), "brief", lead, [{...writer, displayName:lead.id}])).toThrow("重叠");
  });

  it("rejects self assignments, unknown members, empty plans and overflow rather than truncating", () => {
    for (const delegations of [[], Array(7).fill(plan.delegations[0]),
      [{memberId: lead.id, task: "self"}], [{memberId: "missing", task: "alien"}]]) {
      expect(() => apply(initial(), {...plan, delegations})).toThrow();
    }
  });

  it("requires a real claim and bounded editable text on every submission", () => {
    const state = initial();
    apply(state, plan);
    expect(() => apply(state, draft)).toThrow();
    apply(state, claim);
    for (const value of [{...draft, claimed: false}, {...draft, pages: []}, {...draft, pages: Array(5).fill(draft.pages[0])},
      ...["", "a".repeat(81), "bad\u0001", "\ud800", {}].map(p => ({claimed: true, pages:[{title:"A", points:[p]}]}))])
      expect(() => apply(state, value)).toThrow();
    expect(state.pending).toHaveLength(1);
    expect(state.approved).toBeUndefined();
  });

  it("rejects ambiguous verdicts, conflicting approval and invalid feedback targets", () => {
    const state = initial();
    apply(state, plan);
    apply(state, claim);
    apply(state, draft);
    expect(() => applyTurn(state, "approve", [writer], 3, nextTurn(state, "brief", lead, [writer]))).toThrow();
    for (const reply of [{...approve, decision: "unknown"}, {...approve, revisions: [note]},
      ...[[], [note, note], [{...note, task: 2}], [{...note, task: 0}], [{...note, feedback: ""}]]
        .map(revisions => ({...revise, revisions}))]) {
      expect(() => apply(state, reply)).toThrow();
      expect(state.approved).toBeUndefined();
    }
  });

  it("rechecks the new version and caps repeated requests without delivery", () => {
    const state = initial();
    apply(state, plan);
    for (let i = 1; i <= 3; i++) {
      expect(state.round).toBe(i);
      expect(nextTurn(state, "brief", lead, [writer])).toMatchObject({memberId:writer.id, kind:"team_claim"});
      apply(state, claim);
      expect(nextTurn(state, "brief", lead, [writer]).kind).toBe("team_delegate");
      apply(state, {pages:draft.pages});
      expect(nextTurn(state, "brief", lead, [writer]).memberId).toBe(lead.id);
      const review = {...revise,checks:[{...revise.checks[0],version:i}]};
      apply(state, review);
      if (i === 3) {
        expect(state.round).toBe(3);
        expect(state.reviewPause?.pending).toHaveLength(1);
        expect(() => nextTurn(state, "brief", lead, [writer])).toThrow("追加");
      }
    }
    expect(state.approved).toBeUndefined();
  });
});
