import { contextBridge, ipcRenderer } from "electron";
contextBridge.exposeInMainWorld("relay", {
  status: () => ipcRenderer.invoke("relay", "system.status", {}),
  getLogs: (limit = 200) =>
    ipcRenderer.invoke("relay", "system.logs", { limit }),
  openLogsDir: () => ipcRenderer.invoke("relay", "system.openLogsDir", {}),
  remove: (id: string, revision: number) =>
    ipcRenderer.invoke("relay", "local.remove", { id, revision }),
  list: () => ipcRenderer.invoke("relay", "local.list", {}),
  get: (id: string, index: number) =>
    ipcRenderer.invoke("relay", "local.get", { id, index }),
  create: (params: unknown) =>
    ipcRenderer.invoke("relay", "local.create", params),
  update: (params: unknown) =>
    ipcRenderer.invoke("relay", "local.update", params),
  save: (name: string, source: string | Uint8Array) =>
    ipcRenderer.invoke("relay", "copy.export", { name, source }),
  pickWorkspace: () => ipcRenderer.invoke("relay", "workspace.pick", {}),
  detectAgents: () => ipcRenderer.invoke("relay", "agent.detect", {}),
  listPresets: () => ipcRenderer.invoke("relay", "agent.presets", {}),
  fetchModels: (params: unknown) =>
    ipcRenderer.invoke("relay", "agent.fetchModels", params),
  listAgents: () => ipcRenderer.invoke("relay", "agent.list", {}),
  saveAgent: (params: unknown) =>
    ipcRenderer.invoke("relay", "agent.save", params),
  removeAgent: (id: string) =>
    ipcRenderer.invoke("relay", "agent.remove", { id }),
  testAgent: (id: string, verifyResponse = true) => ipcRenderer.invoke("relay", "agent.test", { id, verifyResponse }),
  startCodexDaemon: () =>
    ipcRenderer.invoke("relay", "agent.startCodexDaemon", {}),
  agentInput: (params: unknown) => ipcRenderer.invoke("relay", "agent.input", params),
  connectAntigravity: () => ipcRenderer.invoke("relay", "agent.connectAntigravity", {}),
  disconnectAntigravity: () => ipcRenderer.invoke("relay", "agent.disconnectAntigravity", {}),
  prepareAntigravity: (workspacePath: string, checkOnly = false, selection?: string) =>
    ipcRenderer.invoke("relay", "agent.prepareAntigravity", { workspacePath, checkOnly, selection }),
  bindAntigravitySession: (conversationId: string, workspacePath: string) =>
    ipcRenderer.invoke("relay", "agent.bindAntigravitySession", {
      conversationId,
      workspacePath,
    }),
  listRoles: () => ipcRenderer.invoke("relay", "role.list", {}),
  configureRole: (params: unknown) =>
    ipcRenderer.invoke("relay", "role.configure", params),
  resetRole: (id: string) => ipcRenderer.invoke("relay", "role.reset", { id }),
  createCustomRole: (params: unknown) =>
    ipcRenderer.invoke("relay", "role.createCustom", params),
  updateCustomRole: (params: unknown) =>
    ipcRenderer.invoke("relay", "role.updateCustom", params),
  removeCustomRole: (id: string) =>
    ipcRenderer.invoke("relay", "role.removeCustom", { id }),
  workRevision: () => ipcRenderer.invoke("relay","work.revision",{}),
  groupCards: (groupId:string,sources:string[],runId?:string) => ipcRenderer.invoke("relay","work.cards",{groupId,sources,runId}),
  listTasks: (params: unknown) => ipcRenderer.invoke("relay", "work.list", params),
  getTask: (id: string, verify?: boolean) => ipcRenderer.invoke("relay", "work.get", {id,verify}),
  listGroups: () => ipcRenderer.invoke("relay", "group.list", {}),
  getGroup: (id: string) => ipcRenderer.invoke("relay", "group.get", { id }),
  createGroup: (params: unknown) =>
    ipcRenderer.invoke("relay", "group.create", params),
  updateGroup: (params: unknown) =>
    ipcRenderer.invoke("relay", "group.update", params),
  pinGroup: (id: string, pinned: boolean) =>
    ipcRenderer.invoke("relay", "group.pin", { id, pinned }),
  removeGroup: (id: string) =>
    ipcRenderer.invoke("relay", "group.remove", { id }),
  nextReview: () => ipcRenderer.invoke("relay","review.next",{}),
  reviewScope: (id:string) => ipcRenderer.invoke("relay","review.scope",{id}),
  approveReview: (id:string,sections:number[]) => ipcRenderer.invoke("relay","review.approve",{id,sections}),
  closeReview: (id:string) => ipcRenderer.invoke("relay","review.close",{id}),
  listWorktrees: () => ipcRenderer.invoke("relay","worktree.manage",{action:"list"}),
  inspectWorktree: (id:string) => ipcRenderer.invoke("relay","worktree.manage",{action:"inspect",id}),
  removeWorktree: (id:string,stamp:string) => ipcRenderer.invoke("relay","worktree.manage",{action:"remove",id,stamp}),
  searchGroup: (groupId:string, options:object) =>
    ipcRenderer.invoke("relay","chat.search",{...options,groupId}),
  chatState: (groupId: string, page: object = {}) =>
    ipcRenderer.invoke("relay", "chat.state", { ...page, groupId }),
  chatMemory: (params: unknown) => ipcRenderer.invoke("relay", "chat.memory", params),
  chatSend: (params: unknown) =>
    ipcRenderer.invoke("relay", "chat.send", params),
  listQuestions: (groupId:string,before?:number) => ipcRenderer.invoke("relay","question.list",{groupId,before}),
  submitQuestion: (params:unknown) => ipcRenderer.invoke("relay","question.submit",params),
  questionReceipt: (groupId:string,commandId:string) => ipcRenderer.invoke("relay","question.receipt",{groupId,commandId}),
  cancelQuestion: (params:unknown) => ipcRenderer.invoke("relay","question.cancel",params),
  releaseQuestion: (params:unknown) => ipcRenderer.invoke("relay","question.release",params),
  chatStop: (runId: string) =>
    ipcRenderer.invoke("relay", "chat.stop", { runId }),
  chatReconcile: (groupId: string, runId: string) =>
    ipcRenderer.invoke("relay", "chat.reconcile", { groupId, runId }),
  chatPause: (runId: string) =>
    ipcRenderer.invoke("relay", "chat.pause", { runId }),
  chatResume: (runId: string, teamCallLimit?: number) =>
    ipcRenderer.invoke("relay", "chat.resume", { runId, teamCallLimit }),
  chatAccept: (runId: string, version?: string) =>
    ipcRenderer.invoke("relay", "chat.accept", { runId, version }),
  chatPreview: (groupId: string) => ipcRenderer.invoke("relay", "chat.preview", {groupId}),
  chatReviewControl: (params: unknown) => ipcRenderer.invoke("relay","chat.reviewControl",params),
  openClaude: (params: object) => ipcRenderer.invoke("relay", "conversation.openClaude", params),
  archivedConversations: () => ipcRenderer.invoke("relay", "conversation.archived", {}),
  originalTurn: (params: object) => ipcRenderer.invoke("relay", "conversation.originalTurn", params),
  reviseTurn: (kind: "group" | "direct", params: object) =>
    ipcRenderer.invoke("relay", kind === "group" ? "chat.revise" : "direct.revise", params),
  conversationPreview: (params: object) => ipcRenderer.invoke("relay", "conversation.preview", params),
  changeConversation: (params: object) => ipcRenderer.invoke("relay", "conversation.change", params),
  listDirectThreads: () => ipcRenderer.invoke("relay", "direct.list", {}),
  createDirectThread: (params: unknown) =>
    ipcRenderer.invoke("relay", "direct.create", params),
  updateDirectThread: (params: unknown) =>
    ipcRenderer.invoke("relay", "direct.update", params),
  pinDirectThread: (id: string, pinned: boolean) =>
    ipcRenderer.invoke("relay", "direct.pin", { id, pinned }),
  removeDirectThread: (id: string) =>
    ipcRenderer.invoke("relay", "direct.remove", { id }),
  clearDirectThread: (id: string) =>
    ipcRenderer.invoke("relay", "direct.clear", { id }),
  directState: (threadId: string, page:object={}) =>
    ipcRenderer.invoke("relay", "direct.state", { ...page,threadId }),
  directSend: (params: unknown) =>
    ipcRenderer.invoke("relay", "direct.send", params),
  selectDirectReply: (threadId:string,selectedId:string,messageId:string) =>
    ipcRenderer.invoke("relay","direct.selectReply",{threadId,selectedId,messageId}),
  directRegenerate: (threadId: string) =>
    ipcRenderer.invoke("relay", "direct.regenerate", { threadId }),
  directStop: (threadId: string) =>
    ipcRenderer.invoke("relay", "direct.stop", { threadId }),
  remoteStatus: () => ipcRenderer.invoke("relay", "remote.status", {}),
  remoteStart: (params: unknown) =>
    ipcRenderer.invoke("relay", "remote.start", params),
  remoteStop: () => ipcRenderer.invoke("relay", "remote.stop", {}),
  remoteCreatePairCode: (client:"app"|"browser"="app") =>
    ipcRenderer.invoke("relay", "remote.createPairCode", {client}),
  remoteCancelPairCode: (code:string) =>
    ipcRenderer.invoke("relay", "remote.cancelPairCode", {code}),
  remoteRevokeDevice: (id: string) =>
    ipcRenderer.invoke("relay", "remote.revokeDevice", { id }),
});
