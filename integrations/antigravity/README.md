# Antigravity Sidecar Integration

## Connect Antigravity Desktop on macOS

Use the installed, signed-in Antigravity desktop app and a packaged Relay
in a stable location. Antigravity starts the [official Sidecar](https://antigravity.google/docs/sidecars/)
and supplies its own `agentapi` environment. Relay does not need the `agy` CLI.

1. Open **设置 → Agent 连接 → 本机检测**. For a saved Antigravity connection,
   use **管理连接** in **已添加**.
2. Choose **设置私聊连接** for conversations without a workspace, or
   **设置项目连接** and pick the exact project directory. Relay remembers
   the choice for that scope across restarts. An existing authorization for
   the same profile and directory works through a directory alias too.
3. If another Relay profile has a matching connection, choose **复用** once
   to use that registration, or **创建独立连接** for a separate one. Relay
   recognizes its own launcher and the standard macOS Relay installation.
   A saved choice offers **切回独立连接**. This only changes the current
   profile. It never transfers credentials, conversations or permissions.
4. For a new or disabled registration, open **Automations** in Antigravity.
   Match the name shown in Relay, review the launcher and permissions,
   and enable that entry. Return to Relay to check immediately. The panel
   also checks automatically for two minutes. After that, use **重新检查**.
   Choose **接入** for a new agent once ready.

### Which connection is active?

- The [host registration](https://antigravity.google/docs/sidecars/) lives at
  `~/.gemini/config/sidecars/relay-<profile>-<scope>/sidecar.json`. The last
  part of the visible name identifies both profile and scope. Opening setup
  upgrades an original Relay label in place for the current launcher. The
  folder ID stays the same. Older entries show a short profile code in
  Relay. If two old names match, check the corresponding folder ID and
  command in Antigravity before enabling one.
- **Enabled but waiting** means the host has not answered the local
  handshake. Check that Antigravity is running and the registered copy of
  Relay is still installed. Detection uses no model turns. If you disable
  an entry or change its manifest, Relay stops using it even if the
  worker is still running. Relay never edits the host's global settings.
- Switching connections leaves old conversations on their original
  registration and dedicated host project. Switch back to resume one or
  start a new conversation. If you run Relay in a host-managed environment,
  it uses the host directly and checks conversation metadata before sending.

### Project work and review

A repair run creates an isolated worktree. After the source project is
connected, Relay prepares a separate entry for that worktree and waits up
to two minutes for activation. Enable the named entry in **Automations**
while the run waits. The source grant cannot authorize the worktree.
Use a supported read-only reviewer such as Codex for independent review.
Enable private chat too if the Antigravity developer needs to discuss
blockers in a separate conversation without workspace access.

New conversations start with a visible, neutral connection check that
uses one additional model turn. Relay checks the returned conversation ID
and exact workspace list before sending the task. The worker accepts only
probe, metadata, create and send requests over a private Unix socket.
If delivery is uncertain, check the native conversation and worktree
before retrying. Relay never retries a write automatically.

To remove a connection, disable its entry in **Automations** first,
then remove only its matching Relay Sidecar directory. Retire temporary
worktree entries after use. If Relay moves, recreate entries that reference
the old executable. Relay will not overwrite a changed manifest.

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
