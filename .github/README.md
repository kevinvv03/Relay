<p align="center">
  <img src="assets/relay.png" alt="Relay" width="88">
</p>

<h1 align="center">Relay</h1>

<p align="center">
  <strong>把不同的 Agent 拉进一个群，分工、讨论、审查，一起交付。</strong>
</p>

<p align="center">
  <a href="https://github.com/kevinvv03/Relay/releases/tag/v0.4.0"><img alt="Relay v0.4.0" src="https://img.shields.io/badge/Relay-v0.4.0-6045d6"></a>
  <a href="https://github.com/kevinvv03/Relay/actions/workflows/check.yml"><img alt="Offline checks" src="https://github.com/kevinvv03/Relay/actions/workflows/check.yml/badge.svg?branch=main"></a>
  <a href="https://github.com/kevinvv03/Relay/actions/workflows/mobile-android.yml"><img alt="Build Mobile Android APK" src="https://github.com/kevinvv03/Relay/actions/workflows/mobile-android.yml/badge.svg?branch=main"></a>
  <a href="https://github.com/kevinvv03/Relay/actions/workflows/release-assets.yml"><img alt="Verify release downloads" src="https://github.com/kevinvv03/Relay/actions/workflows/release-assets.yml/badge.svg"></a>
  <a href="../LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0--only-34628a" alt="AGPL-3.0-only"></a>
</p>

<p align="center">
  <strong>中文</strong> · <a href="../README.en.md">English</a> ·
  <a href="https://github.com/kevinvv03/Relay/releases/tag/v0.4.0">版本说明</a> ·
  <a href="../CHANGELOG.md">更新记录</a>
</p>

Relay 是一个在本机运行的 AI 协作工作区。你可以在群里点名 Codex、Antigravity 或接入模型 API 的成员，为每个人指定角色和权限。任务如何分配、谁提出了异议、改动由谁复核，都能在对话中查看。

### 修复一个 Bug，先谈清阻塞点再返修

导出前检查文件是否存在，为什么还是会覆盖原件？小禾发现两个窗口能同时通过检查。林川复现后提出用独占创建，两人约定补上并发测试。林川提交修改，小禾在新的只读会话里复核。

![林川与小禾在群里讨论并发覆盖，确认修复方案后交付补丁并通过复审](assets/group-chat.png)

### 让负责人拆分任务、复核并交付

在群里把主编的角色设为 **Leader**，再切到「团队协作」，输入 `/分工 为社区书架写一份借阅须知，每人限借两本，七天内归还。请核对后交付。` 主编根据群成员的专长和权限分工。小林因排班冲突拒领，主编把原任务改派给小雨。小雨认领后提交初稿，如果漏写了归还期限，主编就请她补齐。复核通过后，你可以在群里确认验收。

需要幻灯片时，选择「制作 PPT」，或输入 `/PPT @主编 请分工做一份读书会招募演示，含封面共三页。报名截止 3 月 10 日，限 20 人。` 主编向研究员和设计师派单。报名页漏了截止日期，主编只退回这一项。复核通过后，在桌面群聊或群文件里预览并保存可编辑的 PPTX。最多退修两轮，仍未通过则停止交付。

![主编分派两页内容，两名成员各自认领，设计师补上截止日期后交付三页演示](assets/team-presentation.png)

两图使用虚构的示例对话。**开发版预览**包括[Leader 分工、改派与 PPT 交付](https://github.com/kevinvv03/Relay/pull/164)、[Claude 接入](https://github.com/kevinvv03/Relay/pull/165)、[ZCode 与 Harness 桌面连接](https://github.com/kevinvv03/Relay/pull/167)和[扫码会话列表](https://github.com/kevinvv03/Relay/pull/163)。下方 v0.4.0 安装包尚未包含这些更新。制作 PPT 请使用支持独立只读任务的连接，例如 Codex、Claude Code 或兼容模型 API。

## 下载 v0.4.0

| 平台 | 下载与校验 | 安装方式 |
| --- | --- | --- |
| macOS · Apple Silicon | [Relay-0.4.0-arm64.dmg](https://github.com/kevinvv03/Relay/releases/download/v0.4.0/Relay-0.4.0-arm64.dmg) · [SHA-256](https://github.com/kevinvv03/Relay/releases/download/v0.4.0/Relay-0.4.0-arm64.dmg.sha256) | 退出旧版，打开磁盘映像，把 Relay.app 拖入「应用程序」并替换旧版。 |
| macOS · 同一应用 | [Relay-0.4.0-arm64.zip](https://github.com/kevinvv03/Relay/releases/download/v0.4.0/Relay-0.4.0-arm64.zip) · [SHA-256](https://github.com/kevinvv03/Relay/releases/download/v0.4.0/Relay-0.4.0-arm64.zip.sha256) | 解压后安装，与 DMG 二选一。 |
| Android · API 24 及以上 | [Relay-Mobile-v0.4.0.apk](https://github.com/kevinvv03/Relay/releases/download/v0.4.0/Relay-Mobile-v0.4.0.apk) · [SHA-256](https://github.com/kevinvv03/Relay/releases/download/v0.4.0/Relay-Mobile-v0.4.0.apk.sha256) | 独立预览包，内置应用代码，无需电脑运行 Metro。 |
| Web · 自行部署 | [Relay-Web-v0.4.0.zip](https://github.com/kevinvv03/Relay/releases/download/v0.4.0/Relay-Web-v0.4.0.zip) · [SHA-256](https://github.com/kevinvv03/Relay/releases/download/v0.4.0/Relay-Web-v0.4.0.zip.sha256) | 解压并将包含 `index.html` 的目录作为 HTTPS 站点根目录。局域网扫码无需下载此包。 |

**分发状态**　macOS 预览包使用本机临时签名，未经 Apple 公证。Android 使用测试签名。本版未提供 iOS 安装包，可用手机浏览器连接电脑。移动截图和浏览器检查均来自 Web 版，未做手机实机验收。

把安装包和对应的 `.sha256` 放在同一目录。以 Mac 磁盘映像为例，校验结果应为 `OK`。

```sh
shasum -a 256 -c Relay-0.4.0-arm64.dmg.sha256
```

## 第一次使用

1. 在首页点「管理连接」，或进入「设置 → Agent 连接」。检测本机工具，或添加模型 API。连接显示已检测到时，按提示验证一次对话。
2. 新建私聊即可单独提问。新建群聊时为成员选择连接和角色。要修改项目，选择有提交记录的 Git 仓库根目录，配置有写入权限的开发者和独立审查者。
3. 在消息框下方选择模式。想先听意见，可以切到「团队协作」，输入 **你们谈谈对导出文件时保护原文件的看法**，核对参与者后发送。

| 目的 | 模式 | 发送后会发生什么 |
| --- | --- | --- |
| 交流或接力 | 对话 | 用 `@甲、@乙` 依次回答，后发言者能读到本轮已完成的发言。引用和代码里的点名不会派发任务。可写角色可能操作项目。 |
| 讨论或交付 | 团队协作 | `/讨论` 独立征询，`/会商` 让成员互相回应并由负责人汇总。需要执行时用 `/分工`，指定负责人可写 `/分工 @成员`。 |
| 检查已有改动 | 仅审查 | 点名审查者，预览并确认允许分享的片段。同一范围补充重审时，旧阻塞须逐项说明解决或撤回依据。换范围会标明未复核项。 |
| 排查或修复并独立复核 | 修复与复审 | 在隔离工作树交付调查报告或代码改动。逐项核实阻塞意见，返修后另开只读会话复审。 |

<p align="center">
  <img width="49%" src="assets/workspace.png" alt="首页可以新建群聊、私聊或管理连接">
  <img width="49%" src="assets/group-chat-dark.png" alt="深色主题中的四种协作模式">
</p>

点击左栏 Relay 或按 **⌘⇧H** 返回首页，按 **⌘K** 搜索。右键群聊或私聊可以重命名、置顶、归档或删除。归档可恢复。默认只更改 Relay，只有 Relay 新建、独占且空闲的受支持 Codex 桌面会话可以勾选同步操作。私聊指令也在列表菜单中，本地保留历史，发送给模型的内容受请求容量限制。

**复制群聊（开发版）**　右键群聊，或在群聊右上角打开「更多操作」，选择「复制群聊」。确认前可修改群名、备注、项目目录和成员。新群沿用角色、Agent 连接和群内提示词，聊天记录、群记忆和应用会话各自独立。沿用同一目录时，两个群操作同一份项目文件。

## 协作策略与上下文工程

以下为桌面开发版能力，v0.4.0 安装包不包含这组更新。

**同一个群会沿用同一个应用会话吗？** 在桌面「对话」里单独点名项目中的 Antigravity 开发者时，Relay 会在原目录和授权下尝试续用该成员绑定的应用会话。点开右侧成员详情查看续用条件，点回复旁的「查看输入」核对这次是否续聊。多人点名、本次跳过历史、团队分工、隔离工作树和独立审查分开处理，避免把个人历史带给其他成员，或把一个目录的操作带入另一个目录。

[Antigravity 桌面连接](../integrations/antigravity/README.md)可以创建和续用会话。归档、恢复和删除只影响 Relay 中的记录，原应用中的会话保留。后台工具取消后，Relay 会继续等同一轮的最终答复。若宿主明确标记答复已截断，Relay 显示可见片段和原因，停止自动交接。请在原应用查看完整内容。旧版已超时的写入任务仍需在核对宿主状态与文件后手动解除限制。

**只想确认问题时**　选择「修复与复审」，例如发出 `@开发者 确认合计是否误用了减法，给出源码位置和复现示例，先不要修改文件。` Relay 会先保留答复。工作树和暂存区均与起始提交一致时，独立审查者会在新的只读会话中核对原始需求、补充要求和报告全文。报告以 64,000 字符为限，疑似含密钥或无法完整核验时停止交接，保留答复和原因。

- 「调查完成」或「无需修改」可以点「确认验收报告」。验收只确认报告结论，调查也可能确认缺陷仍然存在。
- 「修复未完成」或「证据不足」需要退回补充或接管。补充要求后会重新复核。代码变更仍须逐项处理阻塞并记录测试证据或免测原因，清空旧补丁不能改成验收报告。「仅审查」仍须先选定已有差异。

**需要讨论时**　切到「团队协作」，输入 `/会商 @主持、@编辑 现场只有一名志愿者，先验票还是先布置海报？`。首轮各自给出理由，第二轮回应其他成员。首位被点名的成员引用每个人的原话，列出结论和仍需你裁决的问题。两人会商要发言五次。只想听独立意见，用 `/讨论`。两种方式都不改项目。

**改正刚发出的消息。** 在桌面普通群聊或私聊，等上一轮结束后，把指针移到自己最后一条消息上，选择「撤回上一轮」或「编辑后重发」。确认后，该轮请求与回复退出后续对话历史。「查看原记录」可在本机核对原文。重发按修改后的点名和当前权限重新执行，可能再次调用工具。

撤回不删除宿主记录、不还原文件，也无法撤销已经执行的操作。为避免旧内容在原生会话中被再次引用，Relay 会断开涉及该轮的续聊绑定，之前的必要背景可能需要重新提供。含图片或特殊上下文的轮次请在撤回后重新选择材料。正在运行、有待核对写入或无法可靠确认归属的轮次不能直接修订。

**需要交付时**　试试 `/分工 @主编 请统计先算上午 17 人、下午 26 人的合计并拟一个代号。撰稿依赖统计的结果，引用原代号和人数写一句社区展预告。请核实后交付。` 可在无项目的群中把主编连到 Codex 应用，统计连到 Codex CLI，撰稿连到 DeepSeek Harness 应用。

**选择负责人（开发版）**　在「设置 → 角色与提示词」里可以追加、覆盖或恢复内置 Leader 的提示词。建群时把该角色分配给常任负责人。没有点名时，Relay 依次选择群里第一位 Leader、方案设计者、通用成员，最后选首位成员。想临时换人，用 `/分工 @小禾 请统筹本周调研`。第一个点名的成员负责本轮，保留自己的职责，同时遵循全局 Leader 规则。负责人全程只读。

1. **拆分与分配**　[群聊调度器](../apps/desktop/src/relayd/chat.ts)结合成员的职责、连接可用的工具和实际授权。使用自定义角色或修改过提示词的执行候选人会先根据生效提示词生成简短说明，供群内和负责人查看。请勿在角色提示中放入秘密。负责人把原始要求拆成 1–6 项，逐项指定人选和验收标准。
2. **认领与改派**　成员先独立判断自己能否胜任，说明理由后再执行。拒领时，负责人保留原任务、所需工具和文件清单，从符合条件且未拒领过该项的成员中改派。没有合适人选就停止交付。能力说明、认领和改派会增加模型调用次数。
3. **交接与返修**　[任务依赖](../apps/desktop/src/relayd/pipelines/team.ts)决定谁可以先认领。上游交付后，下游能看到就绪的版本，认领后收到直接依赖的正文、页面或文件。如果人数从 34 更正为 43，引用人数的文案和基于文案的后续任务都要重做。独立的场地说明可以保留。
4. **复核与验收**　负责人按原要求核对最新版本、[交付物](../apps/desktop/src/relayd/pipelines/artifacts.ts)和每项依据，最多退修两轮。缺少必要证据或结构化结论相互冲突会停止交付。通过后仍由你确认验收。

**控制调用量**　分工与 PPT 默认最多派发 48 次，可在桌面调整，最高 120 次。规划、能力说明、认领、改派、执行和复核都计数。用完后暂停，可在桌面追加并恢复。一次派发可能产生多次模型请求，费用以服务商记录为准。异常退出后仅在记录可核对时允许继续。外部写入状态不明时先检查宿主和工作区。

### 查看每次发给 Agent 的内容

在桌面群聊或私聊中，点 Agent 回复旁的「查看输入」。例如同时点名开发者和评审者，分别展开两条回复，就能核对谁收到了哪些上游发言。遇到复审、认领、改派或返修时，打开对应那一步的回复即可。可复制全部文本。

- 显示这次调用时 Relay 组装的文字。分开传递的指令、历史消息、用户请求和输出格式按顺序展示。客户端要求合并发送时，保留合并后的原文。图片仅显示数量。续聊时，宿主自行保留的历史和额外指令不在这里。
- 记录保存在本机，随消息删除。手机端无法读取。连接凭据不纳入记录，正文中常见的密钥格式会被遮盖。分享前仍需检查敏感内容。
- 输入记录不能证明模型已收到请求。升级前的消息、未发起调用或未成功记录的消息无法补查。Antigravity 的连接检查不会计入任务输入。

### 群记忆与交付续作

在群聊顶栏打开「群记忆」。

- **保留决定。** 记录已确认的规则，例如「人数按签到统计」。同群同授权下，后续对话和分工会带上这些决定，最多 8 条、合计 4 KiB。讨论、会商和独立审查不读取它们。
- **选择原件。** 从已验收的交付中点「引用原件」或「续作 PPT」，再写明要改什么。传递的是所选正文或页面，最多 160 KiB。需要核对哪些页保持原样时，请逐页检查新版。不会自动读取项目里的文件。
- **单独点名。** 兼容 API 和无项目群的 Antigravity 只读成员（需可核验的私聊授权）由 Relay 组装同群同授权下本人的历史。原生应用能续用会话时由宿主管理原会话的上下文，Relay 不重复拼接个人记录。
- **多人接续。** 默认只按点名顺序传递本轮公开发言。需要跨轮协作时，在群记忆中勾选「接续多人对话」。只带入开启后、同群同授权、同一批成员已经完成的公开纯文本轮次，单独点名的历史不共享。首次授权尚未确定时，该轮不参与接续。关闭后再开启也不会重新带回旧轮次。
- **历史容量。** Relay 优先放入最近的完整问答（16 KiB），再从更早的原文按轮摘取首尾（8 KiB）。这是历史数据预算，实际轮数随内容长度变化。若有省略，可在「查看输入」中核对完整、摘录和未带入的轮数。摘录可能遗漏细节，不会改写原聊天记录。
- **固定约束。** 例如长期要求「金额一律用人民币元，保留两位小数」，请在群记忆中将它固定为约束。约束与参考决策共用 8 条、合计 4 KiB 的容量，每条最多 1 KiB。约束按原文单独发送，适用于普通对话和团队分工，不扩大工具权限。讨论、会商、仅审查和修复与复审仍以本次要求为准。可单次跳过群记忆，或断开 Relay 管理的历史。撤销约束或决策也会断开这些历史，无法收回已发送到宿主的内容。确认撤销固定约束后，可能收过该约束的成员下次会新开原生会话，两端已有记录都会保留。
- **确认范围。** 点名和文件授权以本次正文为准，历史材料不能代你发出新指令。附带决定或原件时，请在正文中明确写出允许写入的相对路径。正文、引用和文本附件合计最多 8,000 个 UTF-8 字节。

### 七种内置角色

| 角色 | 交接时提供什么 |
| --- | --- |
| Leader | 分工依据、依赖、逐项验收结论与返修条件 |
| 方案设计者 | 已知事实、假设、接口、实现顺序和回退办法 |
| 方案评审者 | 可能推翻方案的反例、影响和复验方法 |
| 开发者 | 最小变更、涉及文件和实际执行结果 |
| 代码评审者 | 版本、位置、触发条件和旧阻塞的处理证据 |
| 测试工程师 | 可复现输入、预期与实测差异，区分模拟与真机 |
| 通用成员 | 有来源的事实、推断及待补材料 |

在群设置里打开成员提示词，可预览生效正文和各团队阶段的附加规则。「沿用全局并追加」保留全局修改。「追加群规则」以原始默认值为起点。「本群替换」只改当前群。角色文本不授予工具权限。

文件任务需要指定项目、可写角色和支持写入的连接。仅接入模型 API 的成员没有本地文件工具。请写清要修改的文件名。每项答复最多 12,000 字符，终稿最多 24,000 字符，可复核的 UTF-8 文本文件合计最多 64,000 字节，验收时会再次核对内容。涉及代码修改和独立审查时用「修复与复审」，每份意见关联具体版本，返修后会重新生成快照。

![团队分工、修复流水线、对话和仅审查如何传递原始要求、结果与版本证据](assets/collaboration-context.svg)

### 审查与验收

已有 Codex 会话时，可以按 [MCP 接入说明](../integrations/codex/SETUP.md) 调用 `request_review`。在桌面核对需求和允许分享的差异片段。批准后才会发起审查，报告返回原会话。中断后用同一请求标识和原文重试。

- **选择基线**　修复任务从 Git `HEAD` 开始，原目录未提交的修改不会带入。只想检查这些修改时，请选「仅审查」。
- **处理分歧**　开发者逐条给出证据和方案，审查者独立确认或撤回误报。开发者不能自行核销阻塞。证据不足或两轮后仍有分歧会暂停。新任务默认最多自动返修两次。
- **确认版本**　代码变更需审查通过，并登记同一版本的测试通过记录或免测理由。环境故障、未执行都不算通过。文件变化后需重新核验，验收后由你自行集成工作树。

## 可以连接哪些 Agent

按你平时使用的客户端选择入口。在「设置 → Agent 连接」中完成检测，再验证对话。版本号仅用于记录[已测环境](../config/agent-compatibility.json)。实际可用能力取决于宿主提供的接口、[适配器](../apps/desktop/src/relayd/adapters/manifests.ts)和本机授权。

| 客户端或服务 | 接入方式 | 使用条件 |
| --- | --- | --- |
| Codex | 桌面应用、CLI | 桌面端连接 [App Server](https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md)，CLI 使用 `codex exec`。支持独立只读审查。 |
| Claude | Claude Code CLI、Claude 桌面应用（开发版） | 自动执行需要 [Claude Code](https://code.claude.com/docs/en/cli-reference)。桌面连接可将普通会话移交到 [Code 标签页](https://code.claude.com/docs/en/desktop)，旧版按提示用 `/resume`。移交后的操作留在 Claude。 |
| Antigravity | 桌面应用、CLI | 使用开发版时，在「设置 → Agent 连接 → 本机检测」点击一次「连接 Antigravity」即可私聊。桌面端首次让成员在群项目或隔离工作树执行任务时，Relay 才为该目录建立连接。再次使用会复用同一范围的授权。详见[接入说明](../integrations/antigravity/README.md)。 |
| ZCode | 桌面应用、CLI | 开发版通过应用内置的 [App Server](https://github.com/zai-org/ZCode/blob/main/docs/zcode-protocol.md) 获取当前模型，无需另装 CLI。若应用没有向连接提供可用模型，请检查[模型设置](https://zcode.z.ai/en/docs/configuration)。 |
| DeepSeek Harness | 桌面应用、CLI | 开发版自动使用应用自带的 [ACP 服务](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/acp/acp/README.md)，登录和模型授权由 Harness 管理。独立 CLI 使用 [headless](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/bundle/headless/README.md) 配置。 |
| ACP Agent | 标准输入输出 | 填写启动命令，连接时协商能力。 |
| 模型 API | OpenAI Chat Completions、Anthropic Messages | 填写服务地址、模型和服务商要求的凭据。 |

桌面入口为 Relay 建立独立对话，保留你在应用中已打开的聊天。检测只检查程序，点击「验证对话」才会请求模型并可能使用额度。应用内的部分订阅模型可能不对外部调用开放。

[桌面连接预设](../apps/desktop/src/renderer/app/AgentsPanel.tsx)包含 DeepSeek、OpenAI、Anthropic、Gemini、Kimi、通义千问、OpenRouter 和本机 Ollama，也可以填写自定义地址。在「角色与提示词」中可新建角色、设置读写权限和指令。私聊支持切换模型、粘贴或拖入图片，图片能否发送取决于连接能力。

<p align="center">
  <img width="49%" src="assets/settings.png" alt="设置中的角色与提示词">
  <img width="49%" src="assets/remote-control.png" alt="手机远程控制和写入权限均默认关闭">
</p>

## 在手机上使用

**直接聊天**　打开「与模型对话 → 添加模型连接」，确认服务地址、模型和自己的 API 密钥。请求从手机发给所选服务商，无需扫码或电脑在线。原生应用用 SecureStore 保存密钥，HTTPS 网页只在内存中保留到刷新，服务商须允许浏览器跨域访问。

**控制电脑**　在 Mac「设置 → 手机远程控制」选择「局域网 → 浏览器扫码」，用系统相机打开链接。电脑须保持在线。局域网使用明文 HTTP，仅限同一可信 Wi-Fi。邀请五分钟内限用一次，网页授权最长八小时，可随时撤销。Android 在局域网也请使用浏览器扫码。

**开发版扫码**　连接后先显示可搜索的群聊列表。若要只读查看未归档的桌面私聊，在电脑上开启「允许查看桌面私聊」并重新扫码。旧配对不会自动获得权限。授权覆盖现有和以后未归档的私聊，手机端可查看文字，回复和下载附件请回到桌面。

发起「修复与复审」和「团队协作」须在桌面额外允许修改本地代码。跨网络使用[加密连接](../services/cloud-relay/README.md)时须配置可用服务，配对链接不要分享。跨网浏览器扫码还需配置受信任的 HTTPS 网页，本版 Mac 包未内置该地址。

<p align="center">
  <img width="30%" src="assets/mobile-start.png" alt="手机网页首页的两个入口">
  <img width="30%" src="assets/mobile-model.png" alt="独立聊天的模型连接设置">
  <img width="30%" src="assets/mobile-conversations.png" alt="开发版授权后可搜索群聊及只读私聊">
</p>

<sub>手机图使用 Chrome 手机视口，前两张来自 v0.4.0 网页版，右图为开发版在授权后的会话列表。</sub>

## 架构与构建

![桌面工作区、手机远控和独立聊天的数据路径](assets/engine.svg)

[桌面主进程](../apps/desktop/src/main/index.cts)通过本机 Unix 套接字调用 [relayd](../apps/desktop/src/relayd)。Node.js 24 进程管理任务和 SQLite 数据库。手机远控只开放[指定操作](../apps/desktop/src/relayd/remoteRpcPolicy.ts)，独立聊天则由[移动客户端](../apps/mobile/src/services/providerChat.ts)直接请求服务商。

在 macOS 或 Linux 上准备 Node.js 24、pnpm 10.34.5、Python 3.12 和 uv 0.12.7。在仓库根目录运行以下命令。

```sh
make bootstrap
make check
```

在 Apple Silicon Mac 上可继续执行 `make package-macos` 和 `make test-desktop`。移动端在 `apps/mobile` 下运行 `npm install`、`npm run typecheck` 和 `npm run export:web`。[Android 构建流程](workflows/mobile-android.yml)使用 JDK 17。

## 反馈与许可

请在 [Issues](https://github.com/kevinvv03/Relay/issues) 提供版本、系统、复现步骤和脱敏日志，移除密钥与配对链接。提交 PR 前运行 `make check`。

Copyright © 2026 kevinvv03 · [AGPL-3.0-only](../LICENSE)
