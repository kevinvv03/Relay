# Connect Antigravity Desktop on macOS

Install Antigravity, sign in, and keep the packaged Relay app in a stable
location. In **设置 → Agent 连接 → 本机检测**, click **连接 Antigravity**.
For a saved agent, use its controls in **已添加**. Relay starts the
app if needed, checks the connection and saves the agent. No CLI is needed.

### What the click authorizes

- Private chat starts without a project. Creating a group, scanning for apps
  and checking connection status do not grant directory access.
- When you send a task from the desktop to a member allowed to write in the
  selected group project, Relay connects that directory on demand. A repair
  uses its own Git worktree. Relay verifies its location, repository and
  task branch and connects only that worktree for the repair. Revisions
  reuse that connection. Relay turns off the temporary grant it created
  when you accept or stop the task, or when the task fails. Mobile
  requests cannot activate new connections.
- Relay remembers each scope across restarts. It does not transfer a
  conversation between projects or profiles. For independent review, use
  a supported read-only reviewer such as Codex. Text-only delegation to
  Antigravity without a project or images uses private chat.

### Disconnect and recover

**断开自动管理** turns off the entries this Relay profile enabled, including
its worktrees. Removing the last saved desktop agent also disconnects them.
If the host settings could not be updated at the end of a repair, restore
write access and use **断开自动管理** to retry cleanup.
Previously enabled manual connections remain available. If you disable an
active scope in Antigravity, reconnect in Relay to authorize it again.
Relay will not silently switch to a similarly named connection.

If a connection fails, check that Antigravity is signed in and Relay is
still installed where it was connected. If a project directory changed,
select it again in the group. For a legacy shared connection, **高级设置**
lets you select a matching entry or switch back to a separate connection
when automatic management is off. Existing conversations remain bound to
the original entry and host project.

### How the integration works

Relay uses Google's [documented configuration](https://antigravity.google/docs/sidecars/)
to set `sidecars[id].enabled` in `~/.gemini/config/config.json`. This path
skips Antigravity's individual review dialog. The desktop button is the
consent step. Each registration uses a profile and scope identifier and
declares at most one workspace URI. Relay adds no command grants, copies
no login credentials and refuses to overwrite a modified launcher.
Antigravity supplies the worker's `agentapi` environment.

Connection checks use no model turns. A new native conversation begins
with one visible neutral model turn to verify the conversation and exact
workspace list before sending the task. If delivery is uncertain, check
the native conversation and worktree before retrying. Relay never retries
a write automatically.

## Optional cancellation hook

`cancel_hook.py` is a scoped pre-invocation Hook shipped with Relay.

- It reads Relay's mode-`0600` cancellation registry (`<userData>/antigravity_cancel.json`).
- It terminates **only** the exact cancelled `(conversationId, prompt)` turn.
- For unrelated conversations, missing registry files, or malformed input, it always outputs `{}` so normal Antigravity sessions are unaffected.

Example hook command:

```sh
python3 /Applications/Relay.app/Contents/Resources/integrations/antigravity/cancel_hook.py "$HOME/Library/Application Support/Relay/antigravity_cancel.json"
```

## Quiet or interrupted turns

After Antigravity acknowledges the input, an idle interval displays a
progress notice. Relay keeps waiting up to the total deadline. A progress
reply while a background command is running cannot finish the turn. Relay
waits for the matching host completion notice and a final response.

Stopping or reaching the deadline requests cancellation through the
optional hook. An already running tool can still finish later. Relay keeps
the workspace reserved and checks the original conversation after restart.
A late reply is shown for reconciliation only. Verify that the host has
stopped and inspect the files before manually releasing the reservation.
