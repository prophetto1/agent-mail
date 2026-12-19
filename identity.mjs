import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.dirname(fileURLToPath(import.meta.url));

export function validId(id) {
  return typeof id === 'string' && /^[a-z0-9][a-z0-9._-]{0,62}$/i.test(id) &&
    !/\.$/.test(id) && !/^(?:com[0-9]|lpt[0-9]|aux|con|prn|nul)(?:\.|$)/i.test(id);
}

function rosterFile(filename) {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, filename), 'utf8')).agents || {};
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw new Error('Check the JSON in ' + filename);
  }
}

// A local supplement lets a second client register without rewriting a shared roster.
export function loadIdentities() {
  const agents = Object.create(null);
  const names = new Map();
  for (const file of ['identities.json', 'participants.local.json']) {
    for (const [id, info] of Object.entries(rosterFile(file))) {
      if (!validId(id) || agents[id]) throw new Error('Invalid or duplicate participant: ' + id);
      for (const key of [id, ...(info.aliases || [])]) {
        const name = String(key).toLowerCase();
        if (name === 'owner' || (names.has(name) && names.get(name) !== id)) {
          throw new Error('Reserved or ambiguous participant: ' + key);
        }
        names.set(name, id);
      }
      agents[id] = info;
    }
  }
  return { agents };
}

export function canonicalId(name, agents = loadIdentities().agents) {
  const raw = String(name || '').trim().replace(/^@+/, '').toLowerCase();
  if (!raw) return null;
  for (const [id, info] of Object.entries(agents)) {
    if ([id, ...(info.aliases || [])].some(key => String(key).toLowerCase() === raw)) return id;
  }
  return null;
}

export function resolveWho(payload = {}) {
  const { agents } = loadIdentities();
  const explicit = process.env.AGENT_MAIL_WHO;
  if (explicit) return canonicalId(explicit, agents);
  const session = payload.session_id || payload.sessionId || process.env.AGENT_MAIL_SESSION_ID ||
    process.env.CODEX_THREAD_ID || process.env.GROK_SESSION_ID;
  if (session) {
    const matches = Object.keys(agents).filter(id => agents[id].session === session);
    if (matches.length) return matches.length === 1 ? matches[0] : null;
  }
  const normalize = p => {
    const str = path.resolve(p);
    return process.platform === 'win32' ? str.toLowerCase() : str;
  };
  const cwd = normalize(payload.cwd || process.cwd());
  let longest = 0;
  const matches = new Set();
  for (const [id, info] of Object.entries(agents)) {
    for (const base of info.workspaces || []) {
      if (!base) continue;
      const workspace = normalize(base);
      const relative = path.relative(workspace, cwd);
      if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) continue;
      if (workspace.length < longest) continue;
      if (workspace.length > longest) matches.clear();
      matches.add(id);
      longest = workspace.length;
    }
  }
  return matches.size === 1 ? [...matches][0] : null;
}
