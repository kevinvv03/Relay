import { Download, FileCode2, FileDiff, FileText, Presentation } from "lucide-react";
import { formatBytes, type ChatArtifact } from "./chatUtils";

export function AttachmentCard({
  artifact,
  compact = false,
  onPreview,
  onDownload,
}: {
  artifact: ChatArtifact;
  compact?: boolean;
  onPreview: (artifact: ChatArtifact) => void;
  onDownload: (artifact: ChatArtifact) => void;
}) {
  const Icon =
    artifact.presentation ? Presentation : artifact.kind === "diff"
      ? FileDiff
      : artifact.kind === "code"
        ? FileCode2
        : FileText;

  return (
    <div
      className={`attachment-card ${compact ? "is-compact" : ""}`.trim()}
      role="button"
      tabIndex={0}
      onClick={() => onPreview(artifact)}
      onKeyDown={(e) => {
        if (e.currentTarget === e.target && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          onPreview(artifact);
        }
      }}
    >
      <span className={`attachment-icon ${artifact.kind}`}>
        <Icon size={compact ? 16 : 18} />
      </span>
      <div className="attachment-meta">
        <span className="attachment-name" title={artifact.title}>
          {artifact.title}
        </span>
        <span className="attachment-sub">
          {artifact.kind === "diff" ? "补丁 " : ""}{artifact.version} · {artifact.presentation ? "保存 PPTX" : formatBytes(artifact.sizeBytes)} · {artifact.authorName}
        </span>
      </div>
      <button
        type="button"
        className="attachment-dl-btn"
        aria-label={artifact.presentation ? "保存 PPTX" : `下载 ${artifact.title}`}
        title="下载"
        onClick={(e) => {
          e.stopPropagation();
          onDownload(artifact);
        }}
      >
        <Download size={15} />
      </button>
    </div>
  );
}
