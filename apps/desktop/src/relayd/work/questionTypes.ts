export type QuestionState = "queued" | "reserved" | "sending" | "succeeded" | "failed" | "unknown" | "cancelled";

export interface Recipient {
  memberId: string;
  name: string;
  connection: string;
  model: string;
  stamp: string;
  unavailable: string;
}
export type QuestionRequest = {
  commandId: string;
  groupId: string;
  memberId: string;
  stamp: string;
  content: string;
  allowParallel?: boolean;
};
export type Receipt = {
  id: string;
  commandId: string;
  receivedAt: string;
};
export type Question = {
  receipt: Receipt;
  sequence: number;
  memberId: string;
  name: string;
  model: string;
  content: string;
  state: QuestionState;
  attempt: string;
  sentAt: string;
  respondedAt: string;
  firstOutputAt: string;
  finishedAt: string;
  answer: string;
  reason: string;
  released: boolean;
  allowParallel: boolean;
};
export type QuestionControl = {groupId:string;id:string;state:QuestionState;attempt:string};

export type QuestionPage = {
  enabled: boolean;
  recipients: Recipient[];
  items: Question[];
  next?: number;
  active: number;
};
