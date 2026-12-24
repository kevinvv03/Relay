export function QuoteMessage({
  sender,
  snippet,
  onJump,
}: {
  sender: string;
  snippet: string;
  onJump?: () => void;
}) {
  return (
    <button
      type="button"
      className={`quote-ref ${onJump ? "clickable" : ""}`.trim()}
      onClick={onJump}
      disabled={!onJump}
      title={onJump ? "点击定位至原消息" : undefined}
    >
      <span className="quote-ref-bar" aria-hidden="true" />
      <span className="quote-ref-text">
        <strong>{sender}：</strong>
        {snippet}
      </span>
    </button>
  );
}
