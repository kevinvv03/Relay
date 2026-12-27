# Antigravity Sidecar Integration

## Connect Antigravity Desktop on macOS

Use the installed, signed-in Antigravity desktop app and a packaged Relay
in a stable location. Antigravity starts the [official Sidecar](https://antigravity.google/docs/sidecars/)
and supplies its own `agentapi` environment. Relay does not need the `agy` CLI.

1. In Relay, open **设置 → Agent 连接 → 本机检测**. An installed app with
   no connected Sidecar is shown as **待启用**.
2. Choose **设置项目连接** and select the group's exact project directory, or
   **设置私聊连接** for a separate connection with no workspace. Relay writes
   `~/.gemini/config/sidecars/relay-<profile>-<scope>/sidecar.json`.
   It leaves activation and global configuration to the host.
3. In Antigravity **Automations**, review the requested permissions and
   enable the exact **Relay · … · …** name shown in Relay.
4. Keep the detection panel open. Relay checks that scope for two minutes.
   Choose **接入** once connected. Use **重新检测** if you closed the panel.
   A private connection cannot grant project access, and a project connection
   cannot authorize private messages. Reusing a live scope skips setup.
   A Relay process already launched in a managed environment uses the host
   directly and validates conversation metadata before sending.

A repair run creates an isolated worktree. After the source project is
connected, Relay prepares a separate entry for that worktree and waits up
to two minutes for activation. Enable the named entry in **Automations**
while the run waits. The source grant cannot authorize the worktree.
Use a supported read-only reviewer such as Codex for independent review.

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
