import type { Group, GroupMemberDraft } from "./model";

export type GroupCopy = Pick<Group, "name" | "description" | "workspacePath"> & {
  members: Omit<GroupMemberDraft, "id" | "sessionId">[];
};

function copyName(original: string, names: Set<string>) {
  // group.create accepts up to 120 UTF-8 bytes, including the numbered suffix.
  const encoder = new TextEncoder();
  const stem = Array.from(original);
  for (let i = 1; ; i++) {
    const suffix = i === 1 ? " 副本" : " 副本 " + i;
    while (encoder.encode(stem.join("") + suffix).length > 120) stem.pop();
    const candidate = stem.join("").trimEnd() + suffix;
    if (!names.has(candidate)) return candidate;
  }
}

// Start with settings only. group.create can otherwise accept existing member
// IDs and some hosts allow a caller to bind a previous conversation.
export function groupCopyDraft(group: Group, names: string[]): GroupCopy {
  return {
    name: copyName(group.name, new Set(names)),
    description: group.description,
    workspacePath: group.workspacePath,
    members: group.members.map(({displayName, role, agentId, promptMode, promptText}) => ({
      displayName, role, agentId, promptMode, promptText,
    })),
  };
}
