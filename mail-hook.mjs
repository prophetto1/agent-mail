#!/usr/bin/env node
// Grok UserPromptSubmit hook: nudge the agent while its agent-mail inbox has unread messages.
// Reads the hook payload JSON on stdin; writes one hookSpecificOutput JSON object to stdout.
// The hook never marks messages read: read state lives in state\<who>.json { acked: [...] }
// and changes only through mail_read / mail_ack (or a reply file written by hand).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const INBOX_ROOT = path.join(ROOT, 'inbox');
const STATE_DIR = path.join(ROOT, 'state');

function readStdin() {
  return new Promise((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (c) => {
      data += c;
    });
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', () => resolve(data));
  });
}

function norm(p) {
  return String(p || '').replace(/[\\/]+$/, '').toLowerCase();
}

function loadIdentities() {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, 'identities.json'), 'utf8'));
  } catch {
    return { agents: {} };
  }
}

function canonical(name) {
  const raw = String(name || '').trim().replace(/^@+/, '').toLowerCase();
  if (!raw) return null;
  for (const [id, info] of Object.entries(loadIdentities().agents || {})) {
    if (id.toLowerCase() === raw) return id;
    for (const alias of info.aliases || []) {
      if (String(alias).toLowerCase() === raw) return id;
    }
  }
  return null;
}

function resolveWho(payload) {
  if (process.env.AGENT_MAIL_WHO) {
    return canonical(process.env.AGENT_MAIL_WHO) || process.env.AGENT_MAIL_WHO;
  }
  const cfg = loadIdentities();
  const agents = cfg.agents || {};
  const sid = payload.session_id || payload.sessionId;
  if (sid) {
    for (const [id, info] of Object.entries(agents)) {
      if (info.session === sid) return id;
    }
  }
  const cwd = norm(payload.cwd || process.cwd());
  let best = null;
  let bestLen = -1;
  for (const [id, info] of Object.entries(agents)) {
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

function readAcked(who) {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(STATE_DIR, who + '.json'), 'utf8'));
    return Array.isArray(s.acked) ? s.acked : [];
  } catch {
    return [];
  }
}

async function main() {
  const raw = await readStdin();
  let payload = {};
  try {
    payload = JSON.parse(raw || '{}');
  } catch {
    return;
  }
  const event = String(payload.hook_event_name || payload.hookEventName || '').toLowerCase();
  if (event !== 'userpromptsubmit') return;
  const who = resolveWho(payload);
  if (!who) return;
  const dir = path.join(INBOX_ROOT, who);
  if (!fs.existsSync(dir)) return;
  const files = fs
    .readdirSync(dir)
    .filter((f) => /\.md$/i.test(f))
    .sort();
  if (!files.length) return;
  const acked = readAcked(who);
  const unread = files.filter((f) => !acked.includes(f));
  if (!unread.length) return;

  const preview = unread
    .slice(-3)
    .reverse()
    .map((file) => {
      let from = '';
      let subject = '';
      try {
        const text = fs.readFileSync(path.join(dir, file), 'utf8');
        for (const line of text.split(/\r?\n/).slice(0, 8)) {
          const m = /^(From|Subject):\s*(.*)$/.exec(line);
          if (m && m[1] === 'From') from = m[2];
          if (m && m[1] === 'Subject') subject = m[2];
        }
      } catch {
        /* header read is best effort */
      }
      return file + ' | from ' + from + ' | ' + subject;
    });

  const note =
    'Agent mail: ' +
    unread.length +
    ' unread message(s) for ' +
    who +
    ' (' +
    dir +
    '). Newest first: ' +
    preview.join(' ; ') +
    '. Read with the agent-mail tools mail_inbox / mail_read (mail_read marks read), or mail_ack to silence; reply with mail_send.';
  process.stdout.write(
    JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: note } })
  );
}

main().catch(() => {});
