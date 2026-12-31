export type TaskMode = "repair_review" | "review_once" | "team";
export type TaskState = "running" | "paused" | "awaiting_accept" | "accepted" | "failed" | "stopped";
export type TaskLane = "check" | "pending" | "active" | "closed";
export type TaskCursor = { updatedAt: string; number: number };
export type TaskQuery = {
  grouped?: boolean;
  groupId?: string;
  query?: string;
  lane?: TaskLane;
  before?: TaskCursor;
  limit?: number;
};

export interface TaskSummary extends TaskCursor {
  id: string;
  runId: string;
  groupId: string;
  groupName: string;
  title: string;
  mode: TaskMode;
  state: TaskState;
  lane: TaskLane;
  member: string;
  round: number;
  sourceId?: string;
}

export type TaskPage = {
  enabled: boolean;
  tasks: TaskSummary[];
  counts: Record<TaskLane, number>;
  next?: TaskCursor;
};

export type TaskStep = {
  id: string;
  title: string;
  status: string;
  member: string;
  input: string;
  output: string;
  error: string;
  updatedAt: string;
};
export interface TaskDetail extends TaskSummary {
  createdAt: string;
  requirement: string;
  source?: { id: string; text: string; cursor: number };
  version?: string;
  verdict: string;
  partial: boolean;
  takeover: boolean;
  report?: string;
  test?: { status: string; detail: string };
  findings: { id: string; text: string; closed?: { reviewer: string; evidence: string; version: string } }[];
  blocking: string[];
  steps: TaskStep[];
  diff: string;
  truncated: boolean;
  checkpointMissing: boolean;
  files: {label: string; sizeBytes?: number}[];
  verified?: boolean;
  dependencies: { member: string; task: string; dependsOn: number[] }[];
  calls?: { used: number; limit: number };
  revisions: { round: number; text: string }[];
}

export type TaskFocus = Pick<TaskSummary, "id" | "groupId" | "runId" | "sourceId" | "state">;
