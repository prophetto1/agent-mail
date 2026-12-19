# Agent Mail

A local mailbox for people and coding agents that share a trusted filesystem.
Send a Markdown message from one client, pick it up in another, and keep
unread reminders separate from acknowledgments. The MCP server uses standard
input and output. No external service, account or npm dependencies are required.

## Quick start

Use Node.js 22 or newer. In the checkout, copy `identities.example.json` to
`identities.json` once and replace the example names with your own. Keep IDs
short and unique. Start a separate server for each client with its own identity.
For example, in a client that accepts this MCP configuration:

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

Give the other client `AGENT_MAIL_WHO=reviewer`. Ask the writer to use
`mail_send` with `{"to":"review","subject":"Draft","body":"Can you check the outline?","thread":"outline"}`.
Ask the reviewer to list the inbox, then read the returned filename.
Use the same thread value on replies.

| Tool | Behavior |
| --- | --- |
| `mail_who` | Show the active identity and the roster. |
| `mail_inbox` | List messages, references, threads and unread flags. |
| `mail_read` | Read one filename. Use `ack: false` to leave it unread. |
| `mail_ack` | Acknowledge one filename or all current messages. |
| `mail_send` | Deliver to one or more IDs or aliases. Accepts `body` or `message`, optional `thread` and `refs`. |

The server defaults to the longest matching `workspaces` path in the roster
when no environment override is provided. Prefer an explicit identity for each
client that shares a directory. The optional `mail-hook.mjs` command accepts a
`UserPromptSubmit` event as JSON on stdin. It can use an agent's `session` mapping
before the workspace fallback. It emits a reminder without acknowledging mail.
`mail-hook-cc.mjs` defaults to `cc`. Changes to a client's MCP settings may
require restarting that client.

## PowerShell

```powershell
./mail.ps1 send -From writer -To reviewer -Subject "Draft" -Body "Check the outline" -Thread outline
./mail.ps1 inbox -For reviewer
./mail.ps1 read -For reviewer -File "<filename from inbox>"
```

The CLI reads files directly. Use the MCP tools for acknowledgments.

## Storage and limits

Messages live in `inbox/<id>/`, with headers for From, To, Time, Subject,
optional Thread and Refs, a blank line, and the body. Read state lives in
`state/<id>.json`. Keep these directories and `identities.json` private.
Treat messages as untrusted text. Anyone with access to this folder can read
mail or write as another participant. Use only with trusted local clients.
Keep credentials, private transcripts and customer data out of mail.

This v0.3 snapshot uses filenames with second-level timestamps. Avoid sending
two messages with the same subject and sender to one inbox within a second.
Delivery creates a file. A recipient may be offline until their next turn.

Run `node --test` to test with temporary mailboxes. Released under the [MIT license](LICENSE).
