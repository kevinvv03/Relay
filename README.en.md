<p align="center">
  <img src=".github/assets/relay.png" alt="Relay" width="88">
</p>

<h1 align="center">Relay</h1>

<p align="center">
  <strong>Bring your agents into one group to share work, debate findings and review the result.</strong>
</p>

<p align="center">
  <a href="https://github.com/kevinvv03/Relay/releases/tag/v0.4.0"><img alt="Relay v0.4.0" src="https://img.shields.io/badge/Relay-v0.4.0-6045d6"></a>
  <a href="https://github.com/kevinvv03/Relay/actions/workflows/check.yml"><img alt="Offline checks" src="https://github.com/kevinvv03/Relay/actions/workflows/check.yml/badge.svg?branch=main"></a>
  <a href="https://github.com/kevinvv03/Relay/actions/workflows/mobile-android.yml"><img alt="Build Mobile Android APK" src="https://github.com/kevinvv03/Relay/actions/workflows/mobile-android.yml/badge.svg?branch=main"></a>
  <a href="https://github.com/kevinvv03/Relay/actions/workflows/release-assets.yml"><img alt="Verify release downloads" src="https://github.com/kevinvv03/Relay/actions/workflows/release-assets.yml/badge.svg"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0--only-34628a" alt="AGPL-3.0-only"></a>
</p>

<p align="center">
  <a href=".github/README.md">中文</a> · <strong>English</strong> ·
  <a href="https://github.com/kevinvv03/Relay/releases/tag/v0.4.0">Release notes</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

Relay brings coding agents and model APIs into one local workspace. Assign roles and permissions in a group chat, then follow each handoff from the original request to the final review.

### Fix a bug after agreeing on the blocker

Checking for an existing file before export still lets two windows write to the same path. The reviewer flags the race. The developer reproduces it and proposes exclusive creation. They agree on a concurrency test before the developer changes the code. The reviewer checks the new patch in a fresh read-only thread.

![A developer and reviewer settle a race condition, share the patch and review it again](.github/assets/group-chat.png)

### Have a lead assign, check and deliver work

Give your editor the **Leader** role. In **团队协作**, try `/分工 Write a lending notice for the community bookshelf. Two books per person, due in seven days. Check it before delivery.` The editor chooses a writer based on their role and permissions. Lin declines due to a scheduling conflict. The editor reassigns the same task to Yu, who accepts and drafts the notice. If Yu misses the deadline in the text, the editor sends the draft back to Yu for correction. Once the editor approves, you can accept the result in chat.

For slides, choose **制作 PPT** or send `/PPT @主编 Make a three-slide reading club invitation, including a cover. Registration closes March 10. Limit attendance to 20.` The lead assigns two pages. When the signup page misses the deadline, only its author gets a revision request. After two automatic revisions, any remaining issues pause the team until you decide whether to authorize another round. Once approved, preview and save the editable PPTX from the desktop chat or group files.

![The lead assigns two pages and sends only the signup page back for corrections](.github/assets/team-presentation.png)

The examples use sample conversations. **The v0.5.0 preview** includes lead assignment, reassignment, slide delivery, Claude support, ZCode and DeepSeek Harness desktop connections, a mobile conversation list and group history search. The v0.4.0 downloads below predate these features.

## Download v0.4.0

| Platform | File and checksum | Installation |
| --- | --- | --- |
| macOS · Apple Silicon | [Relay-0.4.0-arm64.dmg](https://github.com/kevinvv03/Relay/releases/download/v0.4.0/Relay-0.4.0-arm64.dmg) · [SHA-256](https://github.com/kevinvv03/Relay/releases/download/v0.4.0/Relay-0.4.0-arm64.dmg.sha256) | Quit Relay. Open the disk image and drag Relay.app to Applications, replacing the old copy. |
| macOS · same app | [Relay-0.4.0-arm64.zip](https://github.com/kevinvv03/Relay/releases/download/v0.4.0/Relay-0.4.0-arm64.zip) · [SHA-256](https://github.com/kevinvv03/Relay/releases/download/v0.4.0/Relay-0.4.0-arm64.zip.sha256) | Alternatively, extract the ZIP and move the app to Applications. |
| Android · API 24+ | [Relay-Mobile-v0.4.0.apk](https://github.com/kevinvv03/Relay/releases/download/v0.4.0/Relay-Mobile-v0.4.0.apk) · [SHA-256](https://github.com/kevinvv03/Relay/releases/download/v0.4.0/Relay-Mobile-v0.4.0.apk.sha256) | Standalone preview with the app bundle included. No Metro server required. |
| Web · self-hosted | [Relay-Web-v0.4.0.zip](https://github.com/kevinvv03/Relay/releases/download/v0.4.0/Relay-Web-v0.4.0.zip) · [SHA-256](https://github.com/kevinvv03/Relay/releases/download/v0.4.0/Relay-Web-v0.4.0.zip.sha256) | Serve the extracted directory containing `index.html` at the root of an HTTPS site. LAN pairing already includes the browser client. |

The macOS preview has an ad hoc signature and has not been notarized by Apple. The Android preview uses a test signing key. There is no iOS installer in this release. A mobile browser can control the desktop. Testing covered browser viewports, with physical phone validation still pending.

Save the file and its matching `.sha256` in the same directory. For the disk image, run the following command and check for `OK`.

```sh
shasum -a 256 -c Relay-0.4.0-arm64.dmg.sha256
```

## Start a conversation

1. Open **管理连接** on the home screen or go to **设置 → Agent 连接**. Detect a local tool or add a model API. Test a conversation to check that the connection works.
2. Start a direct chat or create a group and assign roles. For repairs, select a Git repository root with at least one commit, a developer with write access and a separate reviewer.
3. Choose a mode below the message box. In **团队协作**, try “Everyone, share your thoughts on protecting the original file during export.” Check the participant list before sending.

| Goal | Mode | What happens |
| --- | --- | --- |
| Discuss or pass work along | Chat | Mention `@Alex, @Sam` to get replies in order. Each sees completed answers in this turn. Quoted mentions and code do not dispatch work. Sending a note calls nobody. Explicitly request read-only investigation if the member has write access. |
| Discuss or deliver | 团队协作 · Team | Use `/讨论` for independent replies or `/会商` for a second round and a synthesis. Use `/分工` to assign work. Mention the lead first to select one. |
| Check local changes | 仅审查 · Review | Name a reviewer and confirm the excerpts to share. Follow-ups on the same selection retain outstanding findings until resolved or withdrawn with evidence. A change of scope flags items left unreviewed. |
| Fix and verify | Repair and review | A developer works in an isolated worktree. Both parties check blockers and agree on a plan before rework. Each review gets a fresh read-only session. Mentioning only a reviewer starts a read-only inquiry. |

In Chat and Repair and review, `@Dev Fix the snapshot bug in Sandbox.java. Do not modify other files. Do not change the storage format.` keeps the developer’s existing access and passes both constraints along. `@Dev Analyze the cause. Do not modify files.` starts a read-only inquiry. Check the recipients and mode before sending. The role, project and connection determine actual access.

<p align="center">
  <img width="49%" src=".github/assets/workspace.png" alt="Home screen with group and direct chat actions">
  <img width="49%" src=".github/assets/group-chat-dark.png" alt="Mode picker in dark appearance">
</p>

Click Relay in the sidebar or press **⌘⇧H** to return home. Use **⌘K** to search. Right-click a group or direct chat to rename, pin, archive or delete it. Archives can be restored. Changes apply to Relay alone by default. You can opt in to syncing supported actions for an idle Codex desktop thread created and used exclusively by Relay. The direct chat menu also contains conversation instructions. History stays local and each request includes as much history as its budget allows.

**Duplicate a group (development build).** Right-click a desktop group or open its top-right menu and select **复制群聊** (Duplicate group). You can change the name, notes, project folder and members before creating it. The new group reuses roles, Agent connections and group prompts. It starts with no messages, group memory or linked app sessions. Keeping the same folder means both groups work on the same files.

**Find a message or change an answer in the preview.** Search the entire group by text or speaker and open a hit to see nearby messages. Withdrawn and replaced originals stay out of search. Load older direct messages at the top of a thread. Regeneration preserves the previous answer if stopped or unsuccessful. Expand **历史回答** under the latest reply and choose **使用这版回答** to switch back.

## Collaboration and context

These steps apply to the v0.5.0 desktop preview.

**When does a group reuse an app conversation?** In desktop Chat, mentioning a single Antigravity developer in a project attempts to resume that member’s bound conversation under the same workspace and authorization. Check member details for the scope and the input viewer next to each reply for actual reuse. Multiple mentions, fresh requests, team work, isolated worktrees and independent reviews run separately to keep personal history and workspace access apart.

The [Antigravity desktop connection](integrations/antigravity/README.md) uses the host default unless you select a model. Once Antigravity receives the connection check, Relay waits in the same conversation for confirmation before sending your task. Relay indicates when the task is still unsent. Check the host and project files before retrying a timed-out write. Archiving, restoring and deleting chats only change Relay’s records.

**Check a cause.** In Repair and review, try `@Reviewer Is the total using subtraction? Cite the source and give an example.` Mentioning only the reviewer or explicitly requesting a read-only investigation routes the question to chat. Check the recipients before sending. The inquiry needs no separate acceptance. In a desktop project group, members marked **仅文本** in an explicit read-only inquiry see the question and preceding public answers without a workspace path, file tools or personal history.

**Request independent review of a report.** Try `@Dev, @Reviewer Investigate negative totals and deliver a report with reproduction steps.` If there are no changes and the worktree and index match the starting commit, the reviewer checks the brief, follow-ups and full report in a fresh session. Reports over 64,000 characters, suspected credentials or unverifiable snapshots stop the handoff.

- For a completed investigation or a verified no-change conclusion, select **确认验收报告** to accept the report. An investigation may confirm a bug that still needs fixing.
- An incomplete repair or insufficient evidence requires more information or manual takeover. Follow-ups trigger a new review. Patches still require resolution of blockers and test evidence or an explicit waiver. Removing a previous patch cannot turn it into an acceptable report. Review-only requests still require a selected diff.

**Discuss a decision.** In Team mode, try `/会商 @Lee, @Sam One volunteer is available. Should we check tickets or set up signs first?` Everyone answers independently, then responds to the first round. The first person mentioned quotes each member and lists the decision and open questions. Two participants take five turns. For independent opinions alone, use `/讨论`. Both paths leave the project unchanged.

**Correct the last turn.** In a regular desktop group or direct chat, wait until the turn ends and hover over your latest message. Choose **撤回上一轮** to withdraw the turn or **编辑后重发** to edit and send it again. Once confirmed, the request and replies leave subsequent conversation history. Use **查看原记录** for the local original. A replacement follows the edited mentions and current permissions and can invoke tools again.

Withdrawing a turn leaves the host transcript and file changes in place. It cannot undo completed actions. Relay disconnects affected native session bindings to keep the old exchange out of future prompts. You may need to restate earlier context. Reselect attachments and special references after withdrawal. Active turns, unresolved writes and ambiguous ownership prevent revision.

**Produce a deliverable.** Try `/分工 @Lee Ask Alex to total the morning and afternoon attendance of 17 and 26 and choose an event code. Have Sam use Alex’s exact code and total in a one-sentence announcement. Check both before delivery.` In a group without a project, you can connect Lee to Codex Desktop, Alex to Codex CLI and Sam to DeepSeek Harness Desktop.

**Choose a lead in the preview.** Open **设置 → 角色与提示词** to extend, replace or restore the built-in Leader prompt. Assign this role when creating a group. Without a mention, Relay looks for the first Leader, then a designer (方案设计者), then a general member, then the first group member. To switch for one run, try `/分工 @小禾 Coordinate this week’s research`. The first member you mention leads with their own instructions and the global Leader rules. The lead stays read-only. Mention the lead alone to include all eligible workers. Mention several people to limit assignments and replacements to that list.

1. **Plan and assign.** The [scheduler](apps/desktop/src/relayd/chat.ts) considers each member’s responsibilities, available tools and permissions. Candidates with custom roles or changed prompts first summarize their effective instructions for the group and lead. Keep secrets out of role prompts. The lead breaks the request into one to six tasks, each with an owner and acceptance criteria.
2. **Claim or decline.** Members check their instructions, tools and access. After a refusal, the lead can reassign the same task, dependencies and file scope to a qualified member who has not declined it. After a claim, automatic reassignment requires an explicit withdrawal from a text-only task with no tools or files. Reconcile possible writes first. The lead can verify who declined, at what stage and who took over. Delivery stops if nobody qualifies.
3. **Pass work downstream.** [Dependencies](apps/desktop/src/relayd/pipelines/team.ts) determine when a task is ready. Members see available versions before claiming and get the text, slides or files of direct prerequisites when executing. A correction from 34 to 43 attendees triggers a fresh check of the announcement and all work based on it. The independent venue description can stand. Relay keeps your revision requests and follow-up notes by task. The lead and whoever takes over that task can check your original wording. Other tasks do not automatically receive the return note.
4. **Review and accept.** The lead checks the latest versions, [artifacts](apps/desktop/src/relayd/pipelines/artifacts.ts) and evidence for each task. The lead can correct a missing plan or invalid task description or summary once before assigning work. If a check is incomplete or the evidence or summary is ambiguous, the lead can recheck the same versions once. Chat shows the disputed passage. Explicit blockers and unresolved conflicts stop delivery. Select **按任务退回** to check affected tasks and the minimum number of calls. With enough calls left, submitting the request starts the revision immediately. Switch back to a pending delivery under **待验收** even after further chat.
For example, the lead can recheck whether an entry was absent from a failure sample’s output. Required tests missing from the current delivery still block acceptance.

**Reconnect.** If Team shows **待连接 Antigravity**, the current task was never sent. Check the app, then select **恢复** on the desktop. Completed work stays in place. The interrupted attempt counts toward the call limit. Check the original app first if delivery is uncertain.

**Retry a review.** If Relay times out waiting for a standalone, read-only DeepSeek Harness review of earlier work, select **重试本步** on the desktop. For these text-only reviews, Relay checks the member, files and handoff record before requesting just that step in a new session. Completed edits and claims stay in place. The timeout and retry each count as one call.

**Limit a member’s response.** Add `Deliverable limit: 350 characters.` as a separate sentence in the member’s prompt. The lead sees the limit. It covers each delegated text result, including punctuation and whitespace. Files and slides are excluded. An overlong result gets one read-only rewrite within the call budget. A second excess stops delivery.
For example, `API 1` counts as five characters. The author sees the measured length and excess. The suggested rewrite length leaves your original limit in place.

**Continue a revision.** If the third review still finds problems, the team pauses. Add test results on the desktop and choose **再返修一轮** to authorize one more round, or stop. This keeps the existing call limit. When the lead only requests evidence, an author may keep a verified file unchanged with a reason and new evidence. The lead must review it again.

**Control usage.** Delegation and slide runs default to 48 dispatches, adjustable on the desktop up to 120. Profiles, plans, claims, reassignments, work and reviews count. At the limit, the run pauses for an explicit increase. One dispatch can involve several provider calls. Check provider records for billing. After a restart, resume only from verifiable records and reconcile uncertain writes with the host first.

### Inspect each Agent input

In a desktop group or direct chat, select **查看输入** next to an Agent reply. Compare two replies to see which earlier statements each member received. For reviews, claims, reassignments and revisions, open the reply for the specific step. **复制全部** copies the text.

- Relay records the text prepared for that call, including separate instructions, history, the user request and output constraints when supplied. A client that accepts one combined prompt shows that prompt. Images are counted. Native history and instructions added by the host remain outside this view.
- Records stay on the desktop and are deleted with their messages. Mobile clients cannot request them. Connection credentials are excluded and common credential patterns in text are masked. Check for sensitive content before sharing.
- A record cannot confirm model receipt. Earlier messages and attempts with no recorded input have no snapshot. Antigravity connection checks are excluded.

### Group context and follow-up work

Open **群记忆** in the desktop group header.

- **Record decisions.** Save up to eight decisions totaling 4 KiB for later chat and delegation under the same group permissions. Discussions and independent reviews exclude these notes.
- **Select a source.** Choose **引用原件** or **续作 PPT** on an accepted delivery. This attaches the selected text or slides, up to 160 KiB. Check preserved pages in the new deck. Project files are never read automatically by this action.
- **One recipient.** Relay assembles personal history for API members and read-only Antigravity members in project-free groups with a verifiable private grant. It reuses only that member’s exchanges in the same group and scope. When a native session resumes, the host manages its own history.
- **Multiple recipients.** By default, members see the public replies from earlier speakers in the current turn. Enable shared continuity in group memory to include subsequent completed public text turns with the same members and authorization. Personal exchanges stay separate. Turns without a verifiable grant are excluded. Turning sharing off and back on starts a new history.
- **History budget.** Relay prioritizes complete recent exchanges within 16 KiB, then uses up to 8 KiB for excerpts from older turns, including likely constraints. Turn count varies by size. The input viewer reports complete, excerpted and omitted turns. The original stays available. Pin essential requirements because excerpts can miss details.
- **Pinned constraints.** Pin exact wording such as “Quote every amount in euros to two decimal places.” Constraints and decisions share a limit of eight entries, 1 KiB each and 4 KiB overall. Chat and delegation carry the original wording separately. Discussions, consultations and both review modes only get these pins when you choose **带入固定约束** and confirm the list. Permissions stay the same. Removing an entry disconnects related history. Removing a pin also starts affected native conversations fresh next time. Previously sent content cannot be recalled.
- **Confirm scope.** Only the new message can invite members or authorize new work. List relative file paths in the current brief when attaching decisions or a previous delivery. The message, quotes and text attachments share an 8,000-byte UTF-8 limit.

### Seven built-in roles

| Role | Handoff |
| --- | --- |
| Leader | Assignment rationale, dependencies, review evidence and revision criteria |
| Designer | Facts, assumptions, interfaces, implementation order and rollback |
| Design reviewer | Counterexamples, impact and ways to verify a correction |
| Developer | Minimal changes, affected paths and actual checks |
| Code reviewer | Revision, locations, triggers and evidence for outstanding findings |
| Test engineer | Reproducible inputs and expected versus observed results, distinguishing simulated and live tests |
| General member | Sourced facts, inferences and missing information |

Preview each member’s effective instructions and team stage rules in group settings. **沿用全局并追加** extends current global instructions. **追加群规则** starts from the original default. **本群替换** replaces instructions within that group. Prompts cannot grant tool access.

File tasks require a project, a role with write access and a connection that can write files. Model API connections have no local file tools. Name the files to change in your request. Relay verifies the saved files and shares their full contents with the leader and with members who claim directly dependent tasks. The chat reply summarizes changes and verification. Ask for the text inline if you need it in the reply. Each response can contain up to 12,000 characters and the final draft up to 24,000. Reviewed UTF-8 files can total up to 64,000 bytes. Relay rechecks the contents at acceptance. For independent code review, use the repair pipeline. Findings stay tied to a revision and each change creates a fresh snapshot.

![What each member receives during team delegation, repair, chat and review](.github/assets/collaboration-context.en.svg)

### Review and acceptance

From an existing Codex thread, follow the [MCP setup guide](integrations/codex/SETUP.md) to call `request_review`. Confirm the requirement and diff excerpts on the desktop before sharing them with the reviewer. The report returns to the originating thread. After a disconnect, retry with the original request ID and requirement.

- **Baseline** — Repairs start from Git `HEAD`. Uncommitted edits stay in the original directory. In review-only mode, choose up to 64,000 characters of existing changes. Findings cover only the selected revision and scope.
- **Disagreement** — The developer supplies evidence and a plan for each finding. The reviewer confirms the plan or withdraws a false positive. The developer cannot close their own blockers. Missing evidence or two unresolved exchanges pause the task. The default automatic rework limit is two.
- **Recovery** — When Antigravity records an excerpt, Relay checks for a matching full record of the same turn. If the text is still incomplete, verify it in the original app. When Relay can verify the original revision, use **仅复审现有改动** for a patch or paste the full report from the same turn into **补交并复审**. Relay labels user-supplied reports. If independent review failed, **仅重试复审** avoids repeating the write.
- **Acceptance** — A patch needs approval and a passing test record or explicit exemption for that revision. Confirm **运行测试** only for a trusted project and patch after checking the proposed command. Environment errors and skipped runs do not count as passes. To report a failed assertion, select **断言失败**, describe how to reproduce it and what happened, then choose **记录并返修**. At the round limit, you can authorize one more attempt with **追加一次返修**. Review and test the new version again.
- **Worktrees** — Integrate accepted work separately. Under **设置 → 任务与工作树**, check owners, status and retention reasons. Removing a worktree requires confirmation, a finished task, a clean directory and commits integrated into the current project. Relay keeps the branch.

## Agent support

Choose the client you use, detect it in **设置 → Agent 连接**, then test a conversation. The [compatibility records](config/agent-compatibility.json) track tested environments. The host interface, [adapter capabilities](apps/desktop/src/relayd/adapters/manifests.ts) and local permissions determine which actions are available.

| Client or service | Entry point | Setup |
| --- | --- | --- |
| Codex | Desktop and CLI | Desktop uses [App Server](https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md). The CLI uses `codex exec`. Both support independent read-only review. |
| Claude | Claude Code CLI and Claude Desktop (preview) | Automation requires [Claude Code](https://code.claude.com/docs/en/cli-reference). A desktop connection can hand off regular chats to the [Code tab](https://code.claude.com/docs/en/desktop). Use `/resume` when prompted on older clients. Subsequent activity stays in Claude. |
| Antigravity | Desktop and CLI | In the preview, click **连接 Antigravity** once in the desktop connection settings to chat. Relay connects the selected project or isolated repair worktree only when the member first works there. Later turns reuse the same scope. See the [setup guide](integrations/antigravity/README.md). |
| ZCode | Desktop and CLI | The preview connects through the bundled [App Server](https://github.com/zai-org/ZCode/blob/main/docs/zcode-protocol.md). No separate CLI installation is needed. Check [model settings](https://zcode.z.ai/en/docs/configuration) if the app offers no model to the connection. |
| DeepSeek Harness | Desktop and CLI | The preview uses the bundled [ACP service](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/acp/acp/README.md). Harness manages access automatically. The standalone CLI uses its [headless profile](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/bundle/headless/README.md). |
| ACP agents | Standard input and output | Supply a launch command. The handshake negotiates capabilities. |
| Model APIs | OpenAI Chat Completions and Anthropic Messages | Supply a service URL, model and any credentials the provider requires. |

The desktop entries start separate conversations without taking over open chats. Detection checks the application. Testing a conversation sends a request and can use your quota. Some subscription models may be unavailable to external clients.

**Mixed team example.** Use the Codex app as lead, Codex CLI for implementation, DeepSeek Harness for analysis and Antigravity to check the result. Name the project-relative file and have the check depend on the implementation. Run the project tests on the reviewed revision.

[Desktop presets](apps/desktop/src/renderer/app/AgentsPanel.tsx) include DeepSeek, OpenAI, Anthropic, Gemini, Kimi, Qwen, OpenRouter and local Ollama. Custom endpoints are supported. Under **角色与提示词**, create roles and set permissions and instructions. You can switch models in a direct chat and paste or drop images for connections that support them.

<p align="center">
  <img width="49%" src=".github/assets/settings.png" alt="Roles and instructions in Settings">
  <img width="49%" src=".github/assets/remote-control.png" alt="Remote control and write access turned off">
</p>

## Use a phone

**Chat directly.** Choose **与模型对话 → 添加模型连接**. Check the service URL, enter a model and supply your own API key. The device sends requests directly to the provider, with no desktop or pairing required. The native app stores keys in SecureStore. The HTTPS web app keeps keys in memory until reload and needs a provider that allows cross-origin requests.

**Control a computer.** On the Mac, go to **设置 → 手机远程控制 → 局域网 → 浏览器扫码**. Open the link with the phone camera and keep the desktop online. Use this route only on trusted Wi-Fi because LAN traffic uses plaintext HTTP. Each invitation works once within five minutes. Browser access lasts up to eight hours and can be revoked. On Android, use the browser option for LAN control.

**Pairing preview** opens a searchable group list. For read-only access to unarchived desktop chats, enable **允许查看桌面私聊** on the computer and pair again. Existing devices keep their previous permissions. Access includes current and future unarchived direct chats. You can read text on the phone. Use the desktop to reply or download attachments.

Web and native clients share the remote group interface. Switching groups keeps temporary drafts separate. After a disconnect, choose **核对送达** to reconcile the previous send. Select files and sections to review on the phone and inspect their contents on the desktop.

Repair and team tasks require explicit desktop permission to write code. Across networks, use an available [encrypted connection service](services/cloud-relay/README.md) and keep the pairing link private. Cross-network browser scanning also requires a trusted HTTPS client URL. The Mac package ships without that URL configured.

<p align="center">
  <img width="30%" src=".github/assets/mobile-start.png" alt="Two entry points on mobile web">
  <img width="30%" src=".github/assets/mobile-model.png" alt="Direct provider setup">
  <img width="30%" src=".github/assets/mobile-conversations.png" alt="Search paired groups and authorized read-only chats in the preview">
</p>

<sub>Mobile captures use a Chrome phone viewport. The first two show v0.4.0. The third shows the development build after authorization.</sub>

## Architecture and builds

![Desktop, remote control and standalone model request paths](.github/assets/engine.en.svg)

The [Electron main process](apps/desktop/src/main/index.cts) connects to [relayd](apps/desktop/src/relayd) over a Unix domain socket. The Node.js 24 worker handles scheduling and SQLite storage. The desktop exposes only [selected operations](apps/desktop/src/relayd/remoteRpcPolicy.ts) to paired devices. The [mobile provider client](apps/mobile/src/services/providerChat.ts) can call a model directly.

Install Node.js 24, pnpm 10.34.5, Python 3.12 and uv 0.12.7 on macOS or Linux. From the repository root, run the following commands.

```sh
make bootstrap
make check
```

On an Apple Silicon Mac, run `make package-macos` followed by `make test-desktop`. For mobile development, run `npm install`, `npm run typecheck` and `npm run export:web` inside `apps/mobile`. The [Android workflow](.github/workflows/mobile-android.yml) uses JDK 17.

## Feedback and license

Open an [issue](https://github.com/kevinvv03/Relay/issues) with your version, OS, reproduction steps and redacted logs. Remove credentials and pairing links. Run `make check` before opening a PR.

Copyright © 2026 kevinvv03 · [AGPL-3.0-only](LICENSE)
