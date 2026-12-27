# 在 Codex 中请求 Relay 独立审查

打开 Relay 桌面版并连接本机 Codex。使用 Node.js 24.16 或更高版本，在要审查的 Git 仓库根目录启动支持工具调用元数据的 Codex。仓库需要有 HEAD 和本地改动。

下面的设置仅用于本次 CLI 会话。若安装位置不同，请调整应用路径。

```sh
codex -c 'mcp_servers.relay_review.command="node"' \
  -c 'mcp_servers.relay_review.args=["/Applications/Relay.app/Contents/Resources/relayd/reviewMcp.js"]' \
  -c 'mcp_servers.relay_review.tool_timeout_sec=630'
```

让 Codex 调用 relay_review 的 request_review，提供任务原文 requirement 和本次唯一的 requestId（字母、数字、下划线或短横线）。仅提交打算分享的要求。工具使用启动目录和宿主提供的 threadId，不能通过参数指定其他项目、代替桌面批准或执行命令。

在桌面核对要求和差异片段。批准后才启动独立审查，报告回到发起工具调用的会话。取消、连接中断或超时后，在原会话使用相同的标识和原文重试。已确认收取的报告不再返回正文。需要审查新版本时请使用新标识。

需要预先限定版本的集成可以把 Relay 预览的完整摘要设为该 MCP 进程的 RELAY_REVIEW_DIGEST。摘要不匹配时请求会被拒绝。已有的桌面确认仍然必需。缺少 threadId、权限或可用的本机套接字时，请检查接入配置，保留宿主的权限限制。
