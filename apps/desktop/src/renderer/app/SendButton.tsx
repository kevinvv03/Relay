import { Send } from "lucide-react";

export function SendButton({ reason, onSend }: { reason: string; onSend: () => void }) {
  const hint = reason || "发送消息 (Enter)";
  return (
    <span className="send-control" tabIndex={reason ? 0 : undefined}
      title={hint} aria-label={reason || undefined}>
      <button type="button" className="send-btn" title={hint} aria-label="发送消息"
        disabled={Boolean(reason)} onClick={onSend}>
        <Send size={15} />
      </button>
    </span>
  );
}
