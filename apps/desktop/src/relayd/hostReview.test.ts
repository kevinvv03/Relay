import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect, vi } from "vitest";
import { snapshot } from "./reviewEvidence.js";
import { hostReview } from "./hostReview.js";
import { runCodexDesktopTurn } from "./nativeCodex.js";
import { dispatch } from "./server.js";

vi.mock("./nativeCodex.js", async importOriginal=>({
  ...await importOriginal<typeof import("./nativeCodex.js")>(),
  resolveCodexSocket:()=>"/fixture",
  runCodexDesktopTurn:vi.fn(async ()=>({ok:true,reply:"result"})),
}));

it("sends just selected hunks and replays only an unacknowledged source receipt", {timeout:20000}, async ()=>{
  const dir = mkdtempSync(join(tmpdir(),"review-test-"));
  const workspace = join(dir,"project");
  try {
    execFileSync("git",["init","-q",workspace]);
    const file = join(workspace,"test.txt");
    const rows = Array.from({length:50},(_,i)=>String(i));
    writeFileSync(file,rows.join("\n"));
    execFileSync("git",["-C",workspace,"add","."]);
    execFileSync("git",["-C",workspace,"-c","user.name=Test","-c","user.email=t@example.invalid","commit","-qm","base"]);
    rows[1]="selected";
    rows[48]="unrelated";
    writeFileSync(file,rows.join("\n"));
    const params={token:"a".repeat(64),workspace,requirement:"review"};
    const pinned = {...params,expectedDigest:snapshot(workspace).digest};
    writeFileSync(file,"changed after pinning");
    expect(()=>hostReview(dir,"review.request",pinned)).toThrow("预授权");
    expect(hostReview(dir,"review.next",{}).item).toBeNull();
    writeFileSync(file,rows.join("\n"));
    const request=()=>hostReview(dir,"review.request",pinned);
    const {id}=request();
    expect(request().id).toBe(id);
    expect(()=>hostReview(dir,"review.request",{...pinned,expectedDigest:"wrong"})).toThrow("预授权");
    expect(hostReview(dir,"review.scope",{id}).sections).toHaveLength(2);
    await expect(dispatch(dir,"review.approve",{id,sections:[0]})).rejects.toThrow("桌面");
    expect(runCodexDesktopTurn).not.toHaveBeenCalled();
    hostReview(dir,"review.approve",{id,sections:[0]});
    await expect.poll(()=>request().state,{timeout:6000}).toBe("done");
    const opts = vi.mocked(runCodexDesktopTurn).mock.calls[0][0];
    expect(opts.prompt).toContain("selected");
    expect(opts.prompt).not.toContain("unrelated");
    expect(opts.workspacePath).not.toBe(workspace);
    expect(opts).toMatchObject({ephemeral:true,readOnly:true});
    expect(request().report).toBe("result");
    const another={...params,token:"b".repeat(64)};
    const other=hostReview(dir,"review.request",another);
    expect(other.report).toBeUndefined();
    expect(()=>hostReview(dir,"review.ack",{...another,id})).toThrow();
    hostReview(dir,"review.close",{id:other.id});
    expect(hostReview(dir,"review.request",another).state).toBe("declined");
    hostReview(dir,"review.ack",{...params,id});
    expect(request()).toEqual({id,state:"delivered"});
    expect(runCodexDesktopTurn).toHaveBeenCalledTimes(1);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
