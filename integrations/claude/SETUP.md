# 在 Relay 中使用 Claude Code 和 Claude 桌面应用

在终端[安装并登录 Claude Code](https://code.claude.com/docs/en/setup)。运行 `claude --help` 确认支持 `--safe-mode`、`--tools`、`--resume` 和 `--no-session-persistence`。要在桌面应用接续，还需安装 Claude.app，并能使用 Code 标签页。

## 连接和验证

1. 在「设置 → Agent 连接」检测本机程序。选择 **Claude Code CLI** 即可自动收发消息。要在桌面继续工作，选择 **Claude 桌面应用（通过 Claude Code）**。两个入口都使用本机 CLI 及其模型服务配置。也可以手动填写可信的 CLI 可执行文件绝对路径。
2. 「已检测到」说明找到了程序。点击「验证对话」会在临时目录发送一条随机数字指令，使用当前模型的额度。精确回显后显示「已响应」。验证只测试自动收发。
3. 新建私聊，或将连接绑定到群成员后用 `@成员` 点名。普通对话默认保存独立的 Claude Code 会话。清空 Relay 对话不会删除 Claude Code 本地历史。

[非交互式执行](https://code.claude.com/docs/en/headless)使用安全模式，关闭自定义命令和 MCP。私聊和只读角色按消息与提供的证据作答，不运行工具。讨论和独立审查使用新会话，不保存到 Claude Code。获得写权限的角色可使用项目文件工具，不能执行 Shell 测试。请单独验证修改结果。

## 移交到 Claude

在桌面应用连接的私聊顶部或群成员详情中，点击「在 Claude 中继续」。请先结束正在运行的任务。Relay 只移交本次普通对话，保留本地记录。此后两端各自继续，桌面操作使用 Claude 的权限设置。

- 支持 `--desktop` 的 Claude Code 可按指定会话 ID 移交。此操作需要符合条件的订阅登录。
- 旧版会打开 Claude.app。请在 Code 标签页的本地会话输入 `/resume`，选择刚才的对话。若组织策略或第三方服务商限制移交，请继续使用 CLI 入口。
- [桌面应用的交互和账号限制](https://code.claude.com/docs/en/desktop#move-a-cli-session-into-desktop)由 Anthropic 决定。Relay 不读写已有的 Claude Chat 对话。
