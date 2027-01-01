import { ChevronRight, Users } from "lucide-react";
import type { TaskDetail, TaskSummary } from "../../../relayd/work/taskTypes";
import { reviewState } from "../chatUtils";

const modes = {team:"团队协作", review_once:"仅审查", repair_review:"修复与复审"};
export function modeName(task:TaskSummary) {
  return task.teamKind==="consultation" ? "会商" : task.teamKind==="discussion" ? "讨论" : modes[task.mode];
}
const stateName = {running:"执行中",paused:"已暂停",failed:"执行失败",stopped:"已停止",awaiting_accept:"待验收",accepted:"已验收"};

export function taskReview(task: TaskDetail) {
  return reviewState({mode:task.mode,state:task.state,version:task.version,reportOutcome:task.report,
    takeover:task.takeover,latestVerdict:task.verdict,test:task.test});
}

function statusText(task:TaskSummary | TaskDetail) {
  if (task.lane==="check") return "写入待核对";
  // A finished read-only team exchange shares the legacy terminal state
  // with a human-accepted delivery. Show approval only with delivery evidence.
  if (task.mode==="team" && task.state==="accepted" && task.teamKind!=="delivery") return "已完成";
  if (task.state!=="awaiting_accept") return stateName[task.state] ?? "状态待核对";
  if ("checkpointMissing" in task) {
    if (task.takeover) return "已接管";
    if (task.checkpointMissing) return "待核对";
    const review=taskReview(task);
    return review.label ?? (review.canAccept ? "待验收" : "待处理");
  }
  if (task.verdict==="needs_info") return "待补充";
  if (task.verdict==="changes_required") return "需返修";
  // Summaries omit the patch test and takeover checkpoint.
  return task.mode==="team" || (task.mode==="review_once" && task.verdict==="approved") ? "待验收" : "待处理";
}

export function Status({task}: {task: TaskSummary | TaskDetail}) {
  return <span className={"tw-status tw-"+task.lane}>{statusText(task)}</span>;
}

export function time(at: string) {
  return new Date(at).toLocaleString("zh-CN",{month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"});
}

export function TaskCard({task,onOpen,compact=false}:{task:TaskSummary;onOpen:(id:string)=>void;compact?:boolean}) {
  return <button type="button" data-task={task.id} className={"tw-card"+(compact?" tw-inline":"")} onClick={()=>onOpen(task.id)}
    aria-label={`打开任务 T-${task.number} ${task.title}`}>
    <span className="tw-spread"><span className="tw-code">T-{task.number} · {modeName(task)}</span><Status task={task}/></span>
    <strong>{task.title || "查看任务"}</strong>
    <span className="tw-sub"><Users size={14}/><span>{task.groupName}{task.member && " · "+task.member}</span>
      <time>{time(task.updatedAt)}</time><ChevronRight size={14}/></span>
  </button>;
}
