import { ChevronRight, Users } from "lucide-react";
import type { TaskSummary } from "../../../relayd/work/taskTypes";

export const modeName = {team:"团队协作", review_once:"仅审查", repair_review:"修复与复审"};
const stateName = {running:"执行中",paused:"已暂停",failed:"执行失败",stopped:"已停止",awaiting_accept:"待验收",accepted:"已验收"};

export function Status({task}: {task: TaskSummary}) {
  return <span className={"tw-status tw-"+task.lane}>{task.lane==="check" ? "写入待核对" : stateName[task.state] ?? "状态待核对"}</span>;
}

export function time(at: string) {
  return new Date(at).toLocaleString("zh-CN",{month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"});
}

export function TaskCard({task,onOpen,compact=false}:{task:TaskSummary;onOpen:(id:string)=>void;compact?:boolean}) {
  return <button type="button" data-task={task.id} className={"tw-card"+(compact?" tw-inline":"")} onClick={()=>onOpen(task.id)}
    aria-label={`打开任务 T-${task.number} ${task.title}`}>
    <span className="tw-spread"><span className="tw-code">T-{task.number} · {modeName[task.mode]}</span><Status task={task}/></span>
    <strong>{task.title || "查看任务"}</strong>
    <span className="tw-sub"><Users size={14}/><span>{task.groupName}{task.member && " · "+task.member}</span>
      <time>{time(task.updatedAt)}</time><ChevronRight size={14}/></span>
  </button>;
}
