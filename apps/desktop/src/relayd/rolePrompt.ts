const VERDICT_SUFFIX =
  "\n\n请在回复最后附上一个 JSON 代码块：\n```json\n" +
  '{"verdict": "approved" | "changes_required" | "needs_info", ' +
  '"blocking": ["仅列出阻塞问题，无阻塞则为空数组"], ' +
  '"summary": "一句话总结"}\n```';

export function resolvePrompt(
  defaultPrompt: string,
  promptMode: string,
  promptText: string,
): string {
  const extra = promptText.trim();
  if (promptMode === "override") {
    return extra || defaultPrompt;
  }
  if (promptMode === "append" && extra) {
    return `${defaultPrompt}\n\n【补充规则与约束】\n${extra}`;
  }
  return defaultPrompt;
}

export function buildExecutionPrompt(role: { effectivePrompt: string; structuredVerdict: boolean }): string {
  const base = role.effectivePrompt.trim();
  return role.structuredVerdict ? base + VERDICT_SUFFIX : base;
}
