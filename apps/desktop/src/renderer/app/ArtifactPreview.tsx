import { useState } from "react";
import { Check, Copy, Download, FileDiff, FileText, X } from "lucide-react";
import { formatBytes, type ChatArtifact } from "./chatUtils";
import { MarkdownView } from "./MarkdownView";

export function ArtifactPreview({
  artifact,
  onClose,
  onDownload,
}: {
  artifact: ChatArtifact;
  onClose: () => void;
  onDownload: (artifact: ChatArtifact) => void;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    void navigator.clipboard?.writeText(artifact.content).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <aside className="artifact-drawer" aria-label={`预览 ${artifact.title}`}>
      <div className="artifact-drawer-head">
        <div className="artifact-drawer-title">
          <span className={`attachment-icon ${artifact.kind}`}>
            {artifact.kind === "diff" ? (
              <FileDiff size={16} />
            ) : (
              <FileText size={16} />
            )}
          </span>
          <div className="artifact-meta">
            <b>{artifact.title}</b>
            <small>
              {artifact.version} · {artifact.presentation ? "文稿预览" : formatBytes(artifact.sizeBytes)}
              {artifact.authorName ? ` · ${artifact.authorName}` : ""}
            </small>
          </div>
        </div>
        <div className="artifact-drawer-actions">
          <button
            type="button"
            className="icon-btn-subtle"
            title="复制内容"
            onClick={handleCopy}
          >
            {copied ? <Check size={15} /> : <Copy size={15} />}
          </button>
          <button
            type="button"
            className="icon-btn-subtle"
            title="下载文件"
            onClick={() => onDownload(artifact)}
          >
            <Download size={15} />
          </button>
          <button
            type="button"
            className="icon-btn-subtle"
            aria-label="关闭预览"
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </div>
      </div>

      <div className="artifact-drawer-body scroll">
        {artifact.kind === "diff" ? (
          <pre className="diff-pre">
            {artifact.content.split("\n").map((line, i) => (
              <div
                key={i}
                className={
                  line.startsWith("+") && !line.startsWith("+++")
                    ? "plus"
                    : line.startsWith("-") && !line.startsWith("---")
                      ? "minus"
                      : line.startsWith("@@")
                        ? "hunk"
                        : ""
                }
              >
                {line || " "}
              </div>
            ))}
          </pre>
        ) : (
          <div className="artifact-md">
            <MarkdownView content={artifact.content} />
          </div>
        )}
      </div>
    </aside>
  );
}
