import { useState } from "react";

export function ClaudeHandoff({ kind, id, member, disabled, onDone }: {
  kind: "group" | "direct"; id: string; member?: string; disabled: boolean; onDone?: () => void;
}) {
  const [opening, setOpening] = useState(false);
  const handoff = async () => {
    if (!window.confirm(
      "在 Claude 的 Code 标签页继续这次对话？\n\n" +
      "移交后使用 Claude 的权限设置。Relay 保留本地记录，后续消息将另开会话，桌面操作不会同步回来。" +
      "一键移交需要受支持的 Claude Code 和订阅账号。"
    )) return;
    setOpening(true);
    try {
      const result = await window.relay.openClaude({ kind, id, member });
      if (result.manual) {
        window.alert("当前 Claude Code 版本需手动接续。请在 Claude 的 Code 标签页打开本地会话，输入 /resume，选择刚才的对话。\n\n会话 ID  " + result.session);
      }
      onDone?.();
    } catch (error) {
      window.alert(String(error).replace(/^.*Error: /, ""));
    } finally {
      setOpening(false);
    }
  };
  return <button type="button" className="rp-action-btn no-drag" onClick={() => void handoff()}
    disabled={opening || disabled}>{opening ? "正在移交…" : "在 Claude 中继续"}</button>;
}
