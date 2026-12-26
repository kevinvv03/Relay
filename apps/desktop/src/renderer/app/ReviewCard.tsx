import { useState } from "react";
import { AlertCircle, CheckCircle2, ChevronDown, Code2, HelpCircle } from "lucide-react";
import type { ParsedVerdict } from "./chatUtils";
import { MarkdownView } from "./MarkdownView";

export function ReviewCard({
  verdict,
}: {
  verdict: ParsedVerdict & { independent: boolean };
}) {
  const [showDetails, setShowDetails] = useState(verdict.verdict === "changes_required");
  const [showRaw, setShowRaw] = useState(false);

  const meta =
    verdict.verdict === "approved"
      ? {
          icon: <CheckCircle2 size={16} />,
          label: "独立审查通过",
          cls: "approved",
          fallback:
            verdict.suggestions.length > 0
              ? `未发现阻塞问题，提出 ${verdict.suggestions.length} 条改进建议。`
              : "未发现阻塞问题。",
        }
      : verdict.verdict === "changes_required"
        ? {
            icon: <AlertCircle size={16} />,
            label: "审查需修改",
            cls: "changes_required",
            fallback: `发现 ${verdict.blocking.length || 1} 项需要修改的问题。`,
          }
        : {
            icon: <HelpCircle size={16} />,
            label: "需要补充信息",
            cls: "needs_info",
            fallback: "审查者需要进一步上下文确认。",
          };

  const hasDetailItems =
    verdict.blocking.length > 0 || verdict.suggestions.length > 0;

  return (
    <div className={verdict.independent ? `review-card ${meta.cls}` : "role-response"}>
      {verdict.prose && (
        <div className="review-prose">
          <MarkdownView content={verdict.prose} />
        </div>
      )}
      {verdict.independent && <div className="review-card-head">
        <span className="review-badge">
          {meta.icon}
          <strong>{meta.label}</strong>
        </span>
      </div>}
      {verdict.independent ? (
        <p className="review-summary">{verdict.summary || meta.fallback}</p>
      ) : !verdict.prose && (
        <MarkdownView content={verdict.summary || "角色回复"} />
      )}

      <div className="review-actions">
        {hasDetailItems && (
          <button
            type="button"
            className="review-link-btn"
            onClick={() => setShowDetails((v) => !v)}
          >
            <ChevronDown
              size={14}
              className={showDetails ? "rotated" : undefined}
            />
            {showDetails ? "收起详情" : "查看详情"}
          </button>
        )}
        <button
          type="button"
          className="review-link-btn"
          onClick={() => setShowRaw((v) => !v)}
        >
          <Code2 size={13} />
          {showRaw ? "隐藏原始输出" : "查看原始输出"}
        </button>
      </div>

      {showDetails && hasDetailItems && (
        <div className="review-details">
          {verdict.blocking.length > 0 && (
            <div className="review-list-block">
              <small className="review-list-title blocking">阻塞问题</small>
              <ul>
                {verdict.blocking.map((item, idx) => (
                  <li key={idx}>{item}</li>
                ))}
              </ul>
            </div>
          )}
          {verdict.suggestions.length > 0 && (
            <div className="review-list-block">
              <small className="review-list-title">改进建议</small>
              <ul>
                {verdict.suggestions.map((item, idx) => (
                  <li key={idx}>{item}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {showRaw && (
        <pre className="review-raw-json">
          <code>{verdict.rawJson}</code>
        </pre>
      )}
    </div>
  );
}
