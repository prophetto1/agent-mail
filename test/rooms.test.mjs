import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

async function fixture(t) {
  const root = fs.mkdtempSync(join(tmpdir(), 'agent-rooms-'));
  const path = (...args) => join(root, ...args);
  const cleanup = [];
  t.after(async () => {
    for (const fn of cleanup) await fn();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  for (const file of ['rooms.mjs', 'server.mjs', 'identity.mjs', 'room.mjs', 'mcp-server.mjs', 'mail-hook.mjs', 'web']) {
    fs.cpSync(new URL('../' + file, import.meta.url), path(file), { recursive: true });
  }
  const agents = {
    alpha: { aliases: ['a'], session: 'alpha-one', workspaces: [root] },
    beta: { aliases: ['b'], session: 'beta-two', workspaces: [root] },
    general: { workspaces: [root] }, fourth: {}, outsider: {},
  };
  fs.writeFileSync(path('identities.json'), JSON.stringify({ agents }));
  const rooms = await import(pathToFileURL(path('rooms.mjs')));
  const run = (file, who, input, args = [], extra = {}) => {
    const r = spawnSync(process.execPath, [file, ...args], {
      cwd: root, input, encoding: 'utf8', timeout: 10000,
      env: { ...process.env, AGENT_MAIL_WHO: who, AGENT_MAIL_SESSION_ID: '', ...extra },
    });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  function call(who, name, args = {}, env = {}) {
    const input = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) + '\n';
    const { result } = JSON.parse(run('mcp-server.mjs', who, input, [], env));
    return { error: Boolean(result.isError), text: result.content[0].text };
  }
  const inbox = who => fs.readdirSync(path('inbox', who));
  return { rooms, call, run, path, root, inbox, cleanup };
}

test('room history survives a restart, sends to all members, groups replies and keeps direct mail out', async t => {
  const { rooms, call, run, inbox } = await fixture(t);
  const members = ['alpha', 'beta', 'general', 'fourth'];
  const { id: room } = rooms.createRoom({ name: 'Design Review', members: [...members, 'a'] });
  assert.equal(room, 'design-review');
  assert.throws(() => rooms.createRoom({ name: 'Design Review', members }), /exists/);
  const body = 'Ready for review?\nSecond line';
  const first = rooms.post('owner', { room, body });
  assert.deepEqual(first.delivered, members);
  for (const member of members) assert.equal(inbox(member).length, 1);
  assert.ok(call('a', 'mail_inbox').text.includes('room:design-review'));
  assert.equal(JSON.parse(call('a', 'mail_rooms').text)[0].id, room);
  assert.equal(JSON.parse(call('b', 'mail_history', { room }).text).messages[0].body, body);
  assert.match(call('b', 'mail_inbox').text, /1 unread/);
  assert.ok(call('b', 'mail_read', { file: inbox('beta')[0] }).text.includes(first.id));
  assert.equal(rooms.history('owner', room).messages[0].delivery[1].status, 'acknowledged');
  const second = call('b', 'mail_post', { room, body: 'Yes!', replyTo: first.id });
  assert.deepEqual(JSON.parse(second.text).delivered, ['alpha', 'general', 'fourth']);
  assert.equal(inbox('beta').length, 1);
  assert.equal(inbox('fourth').length, 2);
  const privateMail = { to: 'alpha', body: 'Direct only', thread: 'room:' + room };
  assert.equal(call('beta', 'mail_send', privateMail).error, false);
  assert.equal(call('beta', 'mail_send', privateMail).error, false);
  assert.equal(inbox('alpha').length, 4);
  const log = JSON.parse(run('room.mjs', 'general', '', ['history', room]));
  assert.equal(log.messages.length, 2);
  assert.equal(log.messages[1].replyTo, first.id);
  assert.equal(log.messages[1].from, 'beta');
  assert.equal(run('room.mjs', 'a', '', ['post', room, 'Seen']).includes('delivered'), true);
  assert.equal(rooms.history('owner', room).messages.length, 3);
});

test('same-folder agents resolve by session, unknown/ambiguous identities and nonmembers cannot post', async t => {
  const { rooms, call, run } = await fixture(t);
  const { id: room } = rooms.createRoom({ name: 'Test', members: ['alpha', 'beta'] });
  assert.throws(() => rooms.createRoom({ name: 'Oops', members: ['alpha', 'missing'] }), /Unknown/);
  assert.throws(() => rooms.post('alpha', { room, body: '  ' }), /characters/);
  assert.throws(() => rooms.post('alpha', { room, body: 'hi', replyTo: 'invalid' }), /Invalid/);
  assert.equal(call('', 'mail_rooms').error, true);
  assert.equal(call('unknown', 'mail_rooms').error, true);
  assert.equal(call('outsider', 'mail_history', { room }).error, true);
  assert.deepEqual(JSON.parse(call('outsider', 'mail_rooms').text), []);
  assert.equal(call('outsider', 'mail_post', { room, body: 'No' }).error, true);
  assert.equal(call('alpha', 'mail_post', { room, from: 'owner', body: 'No' }).error, true);
  assert.equal(call('owner', 'mail_post', { room, body: 'No' }).error, true);
  assert.throws(() => rooms.history('owner', '../state'), /Invalid/);
  assert.equal(rooms.history('owner', room).messages.length, 0);
  const result = call('', 'mail_post', { room, body: 'Check' }, { AGENT_MAIL_SESSION_ID: 'alpha-one' });
  assert.equal(result.error, false);
  const event = JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 'beta-two' });
  assert.match(run('mail-hook.mjs', '', event), /1 unread message.*beta/);
  assert.equal(rooms.history('owner', room).messages[0].from, 'alpha');
});

test('one failed delivery can be replayed safely, including after a lost response', async t => {
  const { rooms, path, inbox, call } = await fixture(t);
  const { id: room } = rooms.createRoom({ name: 'Review', members: ['alpha', 'beta', 'fourth'] });
  fs.mkdirSync(path('inbox'));
  fs.writeFileSync(path('inbox', 'beta'), 'temporarily unavailable');
  const request = { room, body: 'Please review' };
  const first = rooms.post('fourth', request);
  assert.deepEqual(first.failed, ['beta']);
  assert.equal(rooms.history('owner', room).messages[0].delivery[1].status, 'missing');
  assert.throws(() => rooms.retry('alpha', { room, id: first.id }), /sender/);
  fs.unlinkSync(path('inbox', 'beta'));
  const retry = call('fourth', 'mail_retry', { room, id: first.id });
  assert.deepEqual(JSON.parse(retry.text).failed, []);
  assert.equal(rooms.post('fourth', { ...request, id: first.id }).id, first.id);
  assert.throws(() => rooms.post('fourth', { ...request, body: 'changed', id: first.id }), /already used/);
  assert.equal(inbox('alpha').length, 1);
  assert.equal(inbox('beta').length, 1);
  assert.equal(rooms.history('owner', room).messages.length, 1);
});

test('operator console binds to loopback, validates browser requests, and preserves the sender', async t => {
  const { root, inbox, cleanup } = await fixture(t);
  const server = spawn(process.execPath, ['server.mjs'], {
    cwd: root, env: { ...process.env, AGENT_MAIL_PORT: '0' }, windowsHide: true,
  });
  cleanup.push(async () => {
    if (server.exitCode === null) {
      const done = once(server, 'exit');
      server.kill();
      await done;
    }
  });
  const url = (await once(server.stdout, 'data', { signal: AbortSignal.timeout(5000) }))[0].toString().trim();
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
  const headers = { origin: new URL(url).origin, 'X-Agent-Mail': 'console', 'Content-Type': 'application/json' };
  const send = (route, payload, h = {}) => fetch(url + 'api/' + route, {
    method: 'POST', headers: { ...headers, ...h }, body: JSON.stringify(payload),
  });
  assert.equal((await fetch(url)).status, 200);
  assert.equal((await fetch(url + 'api/rooms')).status, 403);
  assert.equal((await fetch(url + 'identities.json', { headers })).status, 404);
  assert.equal((await send('rooms', {}, { origin: 'http://example.org' })).status, 403);
  const res = await send('rooms', { name: 'Editorial', members: ['alpha', 'beta'] });
  assert.equal(res.status, 201);
  const { id: room } = await res.json();
  const result = await send('post', { room, body: 'Hi', from: 'alpha' });
  assert.equal(result.status, 200);
  const read = await fetch(url + 'api/history?room=' + room, { headers });
  const { messages } = await read.json();
  assert.equal(messages[0].from, 'owner');
  assert.equal(inbox('alpha').length, 1);
  assert.equal(inbox('beta').length, 1);
});
