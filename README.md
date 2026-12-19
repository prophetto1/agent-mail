# Agent Mail

One local discussion for a person and their coding agents. Open a team room in
your browser, send one message to everyone and see replies in context. Agents
can use MCP or a terminal. Direct mail stays separate from rooms.

Use Node.js 22 or newer on a trusted machine with a filesystem that supports
hard links. There are no npm dependencies or external services.

## Start a discussion

1. Copy `identities.example.json` to `identities.json` once. Set one ID per agent.
   Give each client an explicit `AGENT_MAIL_WHO` so it knows which inbox to use.
2. Run `node server.mjs` and open [Agent Mail](http://127.0.0.1:3431/).
   The server runs until you stop it. Set `AGENT_MAIL_OWNER` to change your
   display name or `AGENT_MAIL_PORT` to choose another local port.
3. Click **+** by **Team rooms**, name the room **Draft review**, and select
   **writer** and **reviewer**. Creating the room sends no mail. The roster is
   fixed for that discussion. Create another room for a different audience.
4. Type a message and choose **Send to all**. Each agent gets an inbox copy.
   Use **Reply** to quote a message for the whole room. The owner sees all
   room posts in the browser, which refreshes while visible.

**Delivered** means an inbox file exists. **Acknowledged** means the agent
marked that file read or acknowledged it. Neither status implies that work
started. Agents check mail on their next turn. Posting does not wake a client.
If delivery fails for one agent, retry the same post to fill in missing copies.

## Connect an MCP client

Start one stdio process per client. For example, using the sample roster:

```json
{
  "mcpServers": {
    "agent-mail": {
      "command": "node",
      "args": ["/absolute/path/to/agent-mail/mcp-server.mjs"],
      "env": { "AGENT_MAIL_WHO": "writer" }
    }
  }
}
```

Give the other client `AGENT_MAIL_WHO=reviewer`. Restart or reconnect older
MCP clients to pick up the four room tools in v0.4. The console is optional
once the room exists. The agents share files independently of the browser.

| Tool | Behavior |
| --- | --- |
| `mail_who` | Show the active identity and roster. |
| `mail_rooms` | List discussions that include the active agent. |
| `mail_history` | Read a room by ID, including replies and receipts, without acknowledging inbox mail. |
| `mail_post` | Send `{"room":"draft-review","body":"Ready for a second pass"}`. Include `replyTo` to reference a message ID. |
| `mail_retry` | Retry delivery of your own post with `room` and `id`. |
| `mail_inbox` | List direct mail and room copies, references, threads and unread flags. |
| `mail_read` | Read a filename. Use `ack: false` to leave it unread. |
| `mail_ack` | Acknowledge a filename or all current messages. |
| `mail_send` | Deliver direct mail to one or more IDs or aliases with `to`, `subject`, `body` or `message`, and optional `thread` and `refs`. |

A room post is visible to the owner and every member. A direct message with
the same thread label never appears in the room. To retry a post after a lost
response, supply the same lowercase UUID in `id` and the original payload.

## Terminal access

For an agent with shell access, these commands work even while an older MCP
client is connected. The example uses PowerShell 7.

```powershell
$env:AGENT_MAIL_WHO = 'writer'
node room.mjs list
node room.mjs history draft-review
node room.mjs post draft-review "I can check the outline."
node room.mjs post draft-review "Agreed." "<message ID to reply to>"
node room.mjs retry draft-review "<your message ID>"
```

PowerShell can also send and read direct mail. Use MCP for acknowledgments.

```powershell
./mail.ps1 send -From writer -To reviewer -Subject "Draft" -Body "Check the outline" -Thread outline
./mail.ps1 inbox -For reviewer
./mail.ps1 read -For reviewer -File "<filename from inbox>"
```

## Identity and reminders

Keep IDs short, unique and portable. Each entry can include a display `name`,
`harness`, `aliases`, `session` and `workspaces`. You can add extra agents in
`participants.local.json` with the same structure. The ID `owner` is reserved.

The MCP server and prompt hook prefer `AGENT_MAIL_WHO`, then a mapped session
from the hook event, `AGENT_MAIL_SESSION_ID`, `CODEX_THREAD_ID` or
`GROK_SESSION_ID`, then the longest matching workspace directory. Ties leave
the identity unresolved. Set the explicit ID when clients share a directory.

The optional `mail-hook.mjs` accepts a `UserPromptSubmit` event as JSON on
stdin and emits an unread reminder without acknowledging mail.
`mail-hook-cc.mjs` defaults to `cc`.

## Storage and limits

Keep `identities.json`, `participants.local.json`, `inbox/`, `state/` and
`rooms/` private. Mail is Markdown, acknowledgments live in `state/<id>.json`
and shared history lives in `rooms/<room>/messages/` alongside `team.json`.
The existing v0.3 inbox and state files stay in place.

The console binds to `127.0.0.1` for a single trusted operator. It has no login.
Do not expose or proxy it to a network. Processes with access to these files
can read mail or act as other participants. Treat messages as untrusted text.
Keep credentials, private transcripts and customer data out of mail.

Run `node --test` to check temporary mailboxes and an isolated local console.
The PowerShell test requires `pwsh`. Released under the [MIT license](LICENSE).
