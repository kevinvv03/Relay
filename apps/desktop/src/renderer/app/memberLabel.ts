import { agentStatusLabels, roleLabels, type GroupMember } from "./model";

export function memberLabel(member: GroupMember, running = false) {
  const role = member.roleName || roleLabels[member.role] || member.role;
  const access = member.roleAccessMode === "workspace_write" ? "可写" :
    member.roleAccessMode === "read_only" ? "只读" : "";
  return [
    member.displayName === role ? "" : role,
    member.agentModel || member.agentName || "未绑定",
    access,
    running ? "执行中" : agentStatusLabels[member.agentStatus],
  ].filter(Boolean).join(" · ");
}
