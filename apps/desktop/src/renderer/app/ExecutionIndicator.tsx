export function ExecutionIndicator({
  memberName,
  role,
}: {
  memberName: string;
  role?: string;
}) {
  let action = "正在输入…";
  if (role === "code_reviewer" || role === "design_reviewer" || role === "reviewer") {
    action = "正在审查方案…";
  } else if (role === "developer") {
    action = "正在处理代码…";
  } else if (role === "tester") {
    action = "正在运行测试…";
  } else if (role === "architect") {
    action = "正在整理方案…";
  }

  return (
    <div className="execution-indicator" role="status" aria-live="polite">
      <span className="typing-dots" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
      <span>
        {memberName} {action}
      </span>
    </div>
  );
}
