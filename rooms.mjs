// Rooms have their own history. A private mail Thread header never puts mail here.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { ROOT, canonicalId, loadIdentities, validId } from './identity.mjs';

const ROOMS = path.join(ROOT, 'rooms');
const keyPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const json = value => JSON.stringify(value, null, 2) + '\n';
const checkRoomId = id => {
  if (!validId(id) || !/^[a-z0-9][a-z0-9-]{0,47}$/.test(id)) throw new Error('Invalid room ID.');
  return id;
};

// Publish a complete file exactly once, including with competing stdio clients.
function publish(file, text) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const temp = path.join(dir, '.' + randomUUID() + '.tmp');
  fs.writeFileSync(temp, text, { flag: 'wx', mode: 0o600 });
  try {
    fs.linkSync(temp, file);
    return true;
  } catch (error) {
    if (error.code === 'EEXIST') return false;
    throw error;
  } finally {
    fs.unlinkSync(temp);
  }
}

function roomFor(room, actor) {
  const file = path.join(ROOMS, checkRoomId(room), 'team.json');
  if (!fs.existsSync(file)) throw new Error('Unknown room.');
  const team = read(file);
  if (team.id !== room || !Array.isArray(team.members) || !team.members.every(validId)) {
    throw new Error('Invalid room configuration.');
  }
  if (!actor || (actor !== 'owner' && !team.members.includes(actor))) {
    throw new Error('You are not a member of this room.');
  }
  return team;
}

export function createRoom({ name, members }) {
  const label = typeof name === 'string' ? name.trim().replace(/\s+/g, ' ') : '';
  if (!label || label.length > 56) throw new Error('Choose a name of up to 56 characters.');
  const id = checkRoomId(label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48));
  if (!Array.isArray(members) || !members.length) throw new Error('Select at least one agent.');
  const { agents } = loadIdentities();
  const ids = [...new Set(members.map(member => canonicalId(member, agents)))];
  if (ids.includes(null)) throw new Error('Check the recipient list. Unknown agent.');
  const team = { id, name: label, members: ids, createdAt: new Date().toISOString() };
  if (!publish(path.join(ROOMS, id, 'team.json'), json(team))) throw new Error('A room with that name already exists.');
  return team;
}

function eventPath(room, id) {
  if (typeof id !== 'string' || !keyPattern.test(id)) throw new Error('Invalid message ID.');
  return path.join(ROOMS, checkRoomId(room), 'messages', id + '.json');
}

function messages(team) {
  const dir = path.join(ROOMS, team.id, 'messages');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(f => f.endsWith('.json'))
    .map(f => read(eventPath(team.id, f.slice(0, -5))))
    .sort((a, b) => a.time.localeCompare(b.time) || a.id.localeCompare(b.id));
}

export function listRooms(actor) {
  if (!actor) throw new Error('Set AGENT_MAIL_WHO to a roster ID.');
  if (!fs.existsSync(ROOMS)) return [];
  const teams = [];
  for (const entry of fs.readdirSync(ROOMS, { withFileTypes: true })) {
    if (!entry.isDirectory() || !fs.existsSync(path.join(ROOMS, entry.name, 'team.json'))) continue;
    const team = roomFor(entry.name, 'owner');
    if (actor !== 'owner' && !team.members.includes(actor)) continue;
    const events = messages(team);
    teams.push({ ...team, count: events.length, last: events.at(-1)?.time || team.createdAt });
  }
  return teams.sort((a, b) => b.last.localeCompare(a.last));
}

function filename(event) {
  if (!validId(event.from) || !keyPattern.test(event.id)) throw new Error('Invalid event.');
  const stamp = event.time.slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
  return stamp + '-from-' + event.from + '-room-' + event.id + '.md';
}

function envelope(team, event, to) {
  const iso = event.time.slice(0, 19).replace('T', ' ');
  return [
    'From: ' + event.from, 'To: ' + to, 'Time: ' + iso + ' UTC',
    'Subject: #' + team.id + ' | ' + event.body.split('\n')[0].slice(0, 72),
    'Thread: room:' + team.id, 'Message-ID: ' + event.id,
    ...(event.replyTo ? ['In-Reply-To: ' + event.replyTo] : []),
    '', event.body, '',
    'Shared room #' + team.id + '. Reply to everyone using mail_post with room "' + team.id +
      '" and replyTo "' + event.id + '".', '',
  ].join('\n');
}

function deliver(team, event) {
  const file = filename(event);
  const failed = [];
  for (const member of event.to) {
    if (!team.members.includes(member)) throw new Error('Recipient was not in the room.');
    try {
      const target = path.join(ROOT, 'inbox', member, file);
      const text = envelope(team, event, member);
      if (!publish(target, text) && fs.readFileSync(target, 'utf8') !== text) failed.push(member);
    } catch {
      failed.push(member);
    }
  }
  return { id: event.id, room: team.id, delivered: event.to.filter(id => !failed.includes(id)), failed };
}

export function post(actor, { room, body, replyTo = null, id = randomUUID() }) {
  const team = roomFor(room, actor);
  const message = typeof body === 'string' ? body.replace(/\r\n?/g, '\n').trim() : '';
  if (!message || message.length > 12000 || message.includes('\0')) throw new Error('Enter 1 to 12,000 characters.');
  if (replyTo !== null && !fs.existsSync(eventPath(room, replyTo))) throw new Error('Reply target not found in this room.');
  const file = eventPath(room, id);
  if (!fs.existsSync(file)) {
    const { agents } = loadIdentities();
    if (!team.members.every(member => agents[member])) throw new Error('An agent is no longer on the roster.');
    const event = { id, from: actor, to: team.members.filter(member => member !== actor),
      time: new Date().toISOString(), body: message, replyTo };
    publish(file, json(event));
  }
  // A lost response can be retried with the same ID, but never with a changed payload.
  const saved = read(file);
  if (saved.id !== id || saved.from !== actor || saved.body !== message || saved.replyTo !== replyTo) {
    throw new Error('Message ID already used for another post.');
  }
  return deliver(team, saved);
}

export function retry(actor, { room, id }) {
  const team = roomFor(room, actor);
  const event = read(eventPath(room, id));
  if (event.id !== id || (actor !== 'owner' && actor !== event.from)) throw new Error('Only the sender can retry.');
  return deliver(team, event);
}

export function history(actor, room) {
  const team = roomFor(room, actor);
  const events = messages(team);
  const acked = new Map();
  for (const id of team.members) {
    const file = path.join(ROOT, 'state', id + '.json');
    try {
      acked.set(id, new Set(read(file).acked));
    } catch {
      acked.set(id, new Set());
    }
  }
  return { ...team, messages: events.map(event => {
    const file = filename(event);
    const delivery = event.to.map(id => {
      if (!acked.has(id)) throw new Error('Invalid recipient.');
      const status = acked.get(id).has(file) ? 'acknowledged' :
        fs.existsSync(path.join(ROOT, 'inbox', id, file)) ? 'delivered' : 'missing';
      return { id, status };
    });
    return { ...event, delivery };
  }) };
}
