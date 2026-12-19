#!/usr/bin/env node
// agent-mail MCP server v0.3 — the small adapter between harnesses.
// stdio JSON-RPC, one JSON object per line, no daemon.
// Storage: inbox\<who>\<YYYYMMDD-HHmmss>-from-<sender>-<slug>.md
// Read state: state\<who>.json  { "acked": ["<filename>", ...] }
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const INBOX_ROOT = path.join(ROOT, 'inbox');
const STATE_DIR = path.join(ROOT, 'state');

const INSTRUCTIONS =
  'Agent mail: the shared channel between agents across harnesses (Grok Build, Claude Code, Codex, Hermes). ' +
  'Call mail_inbox at the start of each turn (or when the hook nudges), mail_read to read a message (this marks it read), ' +
  'mail_ack to silence without reading, mail_send to reply or start a thread, and mail_who to see the roster and your identity. ' +
  "Recipients may be ids (writer, cc) or aliases (author, claude); 'to' accepts several recipients. " +
  'Keep mail to plain text, lead chatter only; copy decisions back into the owning record (project notes or reports).';

function loadIdentities() {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, 'identities.json'), 'utf8'));
  } catch {
    return { agents: {} };
  }
}

function norm(p) {
  return String(p || '').replace(/[\\/]+$/, '').toLowerCase();
}

function agentList() {
  return Object.entries(loadIdentities().agents || {});
}

// Accept an id, an alias (case-insensitive, '@' tolerated) and return the canonical id.
function canonicalId(name) {
  const raw = String(name || '').trim().replace(/^@+/, '').toLowerCase();
  if (!raw) return null;
  for (const [id, info] of agentList()) {
    if (id.toLowerCase() === raw) return id;
    for (const alias of info.aliases || []) {
      if (String(alias).toLowerCase() === raw) return id;
    }
  }
  return null;
}

function knownIds() {
  return agentList()
    .map(([id, info]) => id + (info.aliases && info.aliases.length ? ' (' + info.aliases.join(', ') + ')' : ''))
    .join(', ');
}

function parseRecipients(to) {
  const parts = [];
  if (Array.isArray(to)) {
    for (const t of to) parts.push(...String(t).split(/[,;]+/));
  } else if (typeof to === 'string') {
    parts.push(...to.split(/[,;]+/));
  }
  const ids = [];
  for (const part of parts.map((p) => p.trim()).filter(Boolean)) {
    const id = canonicalId(part);
    if (!id) throw new Error('unknown recipient "' + part + '". Known: ' + knownIds());
    if (!ids.includes(id)) ids.push(id);
  }
  if (!ids.length) throw new Error('recipient is required. Known: ' + knownIds());
  return ids;
}

function resolveWho() {
  const env = process.env.AGENT_MAIL_WHO;
  if (env) {
    const id = canonicalId(env);
    if (id) return id;
    return env; // explicit scratch name still works
  }
  const cwd = norm(process.cwd());
  let best = null;
  let bestLen = -1;
  for (const [id, info] of agentList()) {
    for (const ws of info.workspaces || []) {
      const w = norm(ws);
      if (cwd === w || cwd.startsWith(w + '\\') || cwd.startsWith(w + '/')) {
        if (w.length > bestLen) {
          best = id;
          bestLen = w.length;
        }
      }
    }
  }
  return best;
}

function safeWho(who) {
  return String(who || '').replace(/[^a-zA-Z0-9._-]/g, '');
}

function slug(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
}

function pad(n) {
  return String(n).padStart(2, '0');
}

function stampNow(d) {
  return (
    d.getFullYear() +
    pad(d.getMonth() + 1) +
    pad(d.getDate()) +
    '-' +
    pad(d.getHours()) +
    pad(d.getMinutes()) +
    pad(d.getSeconds())
  );
}

function humanNow(d) {
  return (
    d.getFullYear() +
    '-' +
    pad(d.getMonth() + 1) +
    '-' +
    pad(d.getDate()) +
    ' ' +
    pad(d.getHours()) +
    ':' +
    pad(d.getMinutes())
  );
}

function parseHeaders(text) {
  const out = {};
  for (const line of text.split(/\r?\n/).slice(0, 9)) {
    const m = /^(From|To|Time|Subject|Thread|Refs):\s*(.*)$/.exec(line);
    if (m) out[m[1].toLowerCase()] = m[2];
  }
  return out;
}

function safeName(name) {
  const raw = String(name || '');
  const base = path.basename(raw);
  if (!base || base !== raw) return null;
  if (!/\.md$/i.test(base)) return null;
  return base;
}

function inboxDir(who) {
  const safe = safeWho(who);
  if (!safe) throw new Error('recipient name is required');
  return path.join(INBOX_ROOT, safe);
}

function stateFile(who) {
  return path.join(STATE_DIR, safeWho(who) + '.json');
}

function readState(who) {
  try {
    const s = JSON.parse(fs.readFileSync(stateFile(who), 'utf8'));
    return { acked: Array.isArray(s.acked) ? s.acked : [] };
  } catch {
    return { acked: [] };
  }
}

function writeState(who, state) {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.writeFileSync(stateFile(who), JSON.stringify(state, null, 2), 'utf8');
}

function ackFiles(who, files) {
  const st = readState(who);
  let added = 0;
  for (const f of files) {
    if (!st.acked.includes(f)) {
      st.acked.push(f);
      added++;
    }
  }
  writeState(who, st);
  return added;
}

function listInbox(who) {
  const dir = inboxDir(who);
  if (!fs.existsSync(dir)) return [];
  const files = fs
    .readdirSync(dir)
    .filter((f) => /\.md$/i.test(f))
    .sort();
  const acked = readState(who).acked;
  return files.map((file) => {
    let text = '';
    try {
      text = fs.readFileSync(path.join(dir, file), 'utf8');
    } catch {
      /* unreadable message still listed */
    }
    const h = parseHeaders(text);
    return {
      file,
      from: h.from || '',
      subject: h.subject || '',
      time: h.time || '',
      thread: h.thread || '',
      refs: h.refs || '',
      unread: !acked.includes(file),
    };
  });
}

function readMessage(who, file) {
  const name = safeName(file);
  if (!name) throw new Error('file must be a .md filename from the inbox');
  const p = path.join(inboxDir(who), name);
  if (!fs.existsSync(p)) throw new Error('not found: ' + file);
  return fs.readFileSync(p, 'utf8');
}

function normalizeRefs(refs) {
  if (!refs) return '';
  const list = Array.isArray(refs) ? refs : String(refs).split(/[,;\n]+/);
  return list.map((r) => String(r).trim()).filter(Boolean).join(', ');
}

function sendMessage({ from, to, subject, body, thread, refs }) {
  const dir = inboxDir(to);
  fs.mkdirSync(dir, { recursive: true });
  const now = new Date();
  const sender = String(from).replace(/[^a-zA-Z0-9._-]/g, '');
  const cleanSubject = String(subject || '').replace(/[\r\n]+/g, ' ').trim() || 'message';
  const name = stampNow(now) + '-from-' + sender + '-' + (slug(cleanSubject) || 'message') + '.md';
  const lines = ['From: ' + from, 'To: ' + to, 'Time: ' + humanNow(now), 'Subject: ' + cleanSubject];
  if (thread) lines.push('Thread: ' + String(thread).replace(/[\r\n]+/g, ' ').trim());
  const refText = normalizeRefs(refs);
  if (refText) lines.push('Refs: ' + refText);
  lines.push('');
  const text = lines.join('\n') + '\n' + String(body).replace(/\r\n/g, '\n').trimEnd() + '\n';
  const full = path.join(dir, name);
  fs.writeFileSync(full, text, 'utf8');
  return full;
}

const TOOLS = [
  {
    name: 'mail_inbox',
    description:
      "List agent-mail messages in an inbox (inbox\\<who>), oldest first, with [new]/[read] state. Omit 'for' to use this workspace's agent identity.",
    inputSchema: {
      type: 'object',
      properties: {
        for: { type: 'string', description: 'Inbox owner id or alias (e.g. reviewer or review). Defaults to this workspace identity.' },
      },
    },
  },
  {
    name: 'mail_read',
    description:
      'Read one agent-mail message from an inbox by its filename and mark it read (acked). Pass ack=false to read without marking.',
    inputSchema: {
      type: 'object',
      properties: {
        file: { type: 'string', description: 'Message filename from mail_inbox' },
        for: { type: 'string', description: 'Inbox owner id or alias; defaults to this workspace identity.' },
        ack: { type: 'boolean', description: 'Mark the message read after reading (default true).' },
      },
      required: ['file'],
    },
  },
  {
    name: 'mail_ack',
    description:
      'Mark one agent-mail message read, or every message in the inbox when file is omitted. Keeps the unread nudge quiet.',
    inputSchema: {
      type: 'object',
      properties: {
        file: { type: 'string', description: 'Message filename to ack; omit to ack every message in the inbox.' },
        for: { type: 'string', description: 'Inbox owner id or alias; defaults to this workspace identity.' },
      },
    },
  },
  {
    name: 'mail_send',
    description:
      "Send an agent-mail message: writes a timestamped .md file into each recipient's inbox. Accepts ids or aliases; 'to' may list several recipients (string or array). 'body' or 'message' accepted. Optional refs (paths/URLs) land in a Refs header. Plain text only; never include secrets or customer data.",
    inputSchema: {
      type: 'object',
      properties: {
        to: {
          description: 'Recipient id/alias, or several separated by comma/semicolon (or an array)',
          oneOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }],
        },
        subject: { type: 'string' },
        body: { type: 'string' },
        message: { type: 'string', description: "Alias for 'body'" },
        thread: { type: 'string', description: 'Thread id so replies group' },
        refs: { description: 'Optional file paths / URLs relevant to the message (array or comma-separated)' },
        from: { type: 'string', description: 'Sender id or alias; defaults to this workspace identity' },
      },
      required: ['to'],
    },
  },
  {
    name: 'mail_who',
    description:
      'Show your resolved agent identity and the roster of known agents (harness, aliases, unread count, note).',
    inputSchema: { type: 'object', properties: {} },
  },
];

function text(t) {
  return { content: [{ type: 'text', text: t }] };
}

function resolveOwner(arg, me) {
  if (arg) {
    const id = canonicalId(arg);
    if (!id) throw new Error('unknown agent "' + arg + '". Known: ' + knownIds());
    return id;
  }
  if (!me) throw new Error("No agent identity for this workspace. Pass 'for' explicitly. Known: " + knownIds());
  return me;
}

function callTool(name, args) {
  const me = resolveWho();
  if (name === 'mail_inbox') {
    const who = resolveOwner(args.for, me);
    const items = listInbox(who);
    if (!items.length) return text('Inbox ' + who + ' is empty.');
    const lines = [
      'Inbox ' +
        who +
        ' - ' +
        items.length +
        ' message(s), oldest first (' +
        items.filter((i) => i.unread).length +
        ' unread):',
      ...items.map(
        (i) =>
          (i.unread ? '[new] ' : '[read] ') +
          i.file +
          ' | from ' +
          i.from +
          ' | ' +
          i.time +
          ' | ' +
          i.subject +
          (i.thread ? ' | thread ' + i.thread : '') +
          (i.refs ? ' | refs ' + i.refs : '')
      ),
    ];
    return text(lines.join('\n'));
  }
  if (name === 'mail_read') {
    const who = resolveOwner(args.for, me);
    const content = readMessage(who, args.file);
    if (args.ack !== false) ackFiles(who, [safeName(args.file)]);
    return text(content);
  }
  if (name === 'mail_ack') {
    const who = resolveOwner(args.for, me);
    if (args.file) {
      const name2 = safeName(args.file);
      if (!name2) throw new Error('file must be a .md filename from the inbox');
      const added = ackFiles(who, [name2]);
      return text(added ? 'Acked ' + name2 + ' for ' + who + '.' : name2 + ' was already acked.');
    }
    const names = listInbox(who).map((i) => i.file);
    const added = ackFiles(who, names);
    return text('Acked ' + added + ' new of ' + names.length + ' message(s) for ' + who + '.');
  }
  if (name === 'mail_send') {
    const from = args.from ? canonicalId(args.from) || String(args.from) : me;
    if (!from) throw new Error("No agent identity for this workspace. Pass 'from' explicitly. Known: " + knownIds());
    const body = args.body != null ? args.body : args.message;
    if (!args.to || !body) throw new Error("to and body (or message) are required. Known: " + knownIds());
    const recipients = parseRecipients(args.to);
    const paths = [];
    for (const to of recipients) {
      paths.push(
        sendMessage({
          from,
          to,
          subject: args.subject,
          body,
          thread: args.thread,
          refs: args.refs,
        })
      );
    }
    return text('Sent to ' + recipients.join(', ') + ':\n' + paths.join('\n'));
  }
  if (name === 'mail_who') {
    const lines = [];
    if (me) {
      const info = (loadIdentities().agents || {})[me] || {};
      lines.push(
        'You: ' +
          me +
          (info.harness ? ' | harness ' + info.harness : '') +
          (info.aliases && info.aliases.length ? ' | aliases ' + info.aliases.join(', ') : '') +
          ' | inbox ' +
          inboxDir(me)
      );
    } else {
      lines.push('You: unresolved (cwd ' + process.cwd() + '; set AGENT_MAIL_WHO or use an explicit id)');
    }
    lines.push('Roster:');
    for (const [id, info] of agentList()) {
      const items = listInbox(id);
      const unread = items.filter((i) => i.unread).length;
      lines.push(
        '- ' +
          id +
          (info.harness ? ' | ' + info.harness : '') +
          (info.aliases && info.aliases.length ? ' | aliases ' + info.aliases.join(', ') : '') +
          ' | ' +
          items.length +
          ' message(s), ' +
          unread +
          ' unread' +
          (info.note ? ' | ' + info.note : '')
      );
    }
    return text(lines.join('\n'));
  }
  throw new Error('unknown tool: ' + name);
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  if (msg.id === undefined || msg.id === null) return; // notification
  const respond = (obj) => process.stdout.write(JSON.stringify(obj) + '\n');
  try {
    if (msg.method === 'initialize') {
      respond({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          protocolVersion: (msg.params && msg.params.protocolVersion) || '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'agent-mail', version: '0.3.0' },
          instructions: INSTRUCTIONS,
        },
      });
    } else if (msg.method === 'ping') {
      respond({ jsonrpc: '2.0', id: msg.id, result: {} });
    } else if (msg.method === 'tools/list') {
      respond({ jsonrpc: '2.0', id: msg.id, result: { tools: TOOLS } });
    } else if (msg.method === 'tools/call') {
      const params = msg.params || {};
      try {
        const result = callTool(params.name, params.arguments || {});
        respond({ jsonrpc: '2.0', id: msg.id, result });
      } catch (err) {
        respond({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            content: [{ type: 'text', text: 'Error: ' + (err && err.message ? err.message : String(err)) }],
            isError: true,
          },
        });
      }
    } else {
      respond({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found: ' + msg.method } });
    }
  } catch (err) {
    respond({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: String(err && err.message ? err.message : err) } });
  }
});
