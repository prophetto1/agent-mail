const $ = id => document.getElementById(id);
const node = (tag, cls, text) => {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
};
function button(label, action, cls) {
  const el = node('button', cls, label);
  el.type = 'button';
  el.addEventListener('click', action);
  return el;
}
const data = { rooms: [], roster: [], owner: 'You' };
let active = '', thread, revision = 0, sending = false;
const drafts = new Map();
const seen = new Map();
const pending = new Map();
function draft() {
  if (!drafts.has(active)) drafts.set(active, { text: '', reply: null });
  return drafts.get(active);
}
const nameOf = id => id === 'owner' ? data.owner : data.roster.find(a => a.id === id)?.name || id;
function avatar(id) {
  const tone = id === 'owner' ? 0 : 1 + (data.roster.findIndex(a => a.id === id) % 4);
  const initials = nameOf(id).split(/[\s_.-]+/).filter(Boolean).map(w => w[0]);
  return node('span', 'avatar tone' + tone, (initials[0] + (initials.length > 1 ? initials.at(-1) : '')).toUpperCase());
}
function warn(text = '') {
  $('error').textContent = text;
  $('error').hidden = !text;
}
async function request(path, payload) {
  const options = { headers: { 'X-Agent-Mail': 'console' }, signal: AbortSignal.timeout(8000) };
  if (payload) {
    options.method = 'POST';
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(payload);
  }
  const res = await fetch('/api/' + path, options);
  const result = await res.json();
  if (!res.ok) throw new Error(result.error || 'Could not reach Agent Mail.');
  return result;
}

function select(id) {
  if (id === active) return;
  location.hash = id;
  refresh();
}
function showRooms() {
  const list = data.rooms.map(room => {
    const row = button(room.name, () => select(room.id));
    if (active === room.id) row.setAttribute('aria-current', 'page');
    if (!seen.has(room.id)) seen.set(room.id, room.count);
    const count = room.count - seen.get(room.id);
    if (count > 0 && active !== room.id) row.append(node('b', '', count));
    return row;
  });
  $('rooms').replaceChildren(...list);
}
function members() {
  $('members').replaceChildren();
  $('people').hidden = !thread;
  if (!thread) return;
  const count = thread.members.length + 1;
  $('people').textContent = count + ' members';
  $('members').append(node('h2', '', 'Members · ' + count));
  for (const id of ['owner', ...thread.members]) {
    const person = node('div', 'person');
    const info = node('div');
    const agent = data.roster.find(a => a.id === id);
    const meta = id === 'owner' ? 'Room owner' : agent ? (agent.harness || 'Agent') : 'Roster entry missing';
    info.append(node('strong', '', nameOf(id)), node('span', 'meta', meta));
    person.append(avatar(id), info);
    $('members').append(person);
  }
  $('members').append(node('p', '', 'Every post is shared with this room. Agents can pick up their copies on their next turn.'));
}

function syncComposer() {
  $('compose').hidden = !thread;
  if (!thread) return;
  $('audience').textContent = 'To everyone in ' + thread.name + ' · ' + thread.members.length +
    (thread.members.length === 1 ? ' agent' : ' agents');
  $('body').placeholder = 'Message ' + thread.name + '…';
  if ($('body').value !== draft().text) $('body').value = draft().text;
  $('body').disabled = sending;
  $('send').disabled = sending || !draft().text.trim();
  const reply = thread.messages.find(item => item.id === draft().reply);
  $('quote').hidden = !reply;
  $('replyText').textContent = reply ? nameOf(reply.from) + '  ·  ' + reply.body : '';
}
function quote(id) {
  draft().reply = id;
  syncComposer();
  $('body').focus();
}

function receipt(item) {
  const delivered = item.delivery.filter(r => r.status !== 'missing').length;
  const acked = item.delivery.filter(r => r.status === 'acknowledged').length;
  const missing = item.delivery.length - delivered;
  const box = node('details', 'receipt');
  box.dataset.id = item.id;
  const status = 'Delivered ' + delivered + '/' + item.delivery.length + '  ·  ' + acked + ' acknowledged';
  box.append(node('summary', '', missing ? status + '  ·  ' + missing + ' missing' : status));
  for (const row of item.delivery) box.append(node('div', '', nameOf(row.id) + ' — ' + row.status));
  if (missing) {
    box.open = true;
    const room = active;
    const retry = button('Retry missing copies', async () => {
      retry.disabled = true;
      try {
        const result = await request('retry', { room, id: item.id });
        warn(result.failed.length ? 'Delivery still pending for ' + result.failed.join(', ') : '');
        await refresh();
      } catch (err) { warn(err.message); }
      finally { retry.disabled = false; }
    });
    box.append(retry);
  }
  return box;
}

function renderMessages(changedRoom) {
  const scroller = $('scroll');
  const atBottom = changedRoom || scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop < 85;
  const opened = new Set([...document.querySelectorAll('details[open]')].map(d => d.dataset.id));
  const log = $('messages');
  log.replaceChildren();
  if (!thread?.messages.length) {
    const empty = node('div', 'empty');
    empty.append(node('div', 'mark', '#'), node('h3', '', thread ? 'Start the conversation' : 'Create your first room'),
      node('p', '', thread ? 'Send a note to the team. Replies will appear here and in each participant’s inbox.' :
        'Choose the agents you want to talk with. Direct mail stays in individual inboxes.'));
    if (!thread) empty.append(button('New room', openDialog, 'primary'));
    log.append(empty);
    return;
  }
  let day = '';
  const byId = new Map(thread.messages.map(item => [item.id, item]));
  for (const item of thread.messages) {
    const date = new Date(item.time);
    if (date.toDateString() !== day) {
      day = date.toDateString();
      log.append(node('div', 'day', day === new Date().toDateString() ? 'Today' : day));
    }
    const article = node('article');
    article.id = 'msg-' + item.id;
    const content = node('div', 'content');
    const line = node('div', 'line');
    const stamp = node('time', '', date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }));
    stamp.dateTime = item.time;
    line.append(node('strong', '', nameOf(item.from)), stamp, button('Reply', () => quote(item.id), 'reply'));
    content.append(line);
    const parent = byId.get(item.replyTo);
    if (parent) content.append(button(nameOf(parent.from) + '  ·  ' + parent.body,
      () => $('msg-' + parent.id)?.scrollIntoView({ block: 'center' }), 'quote'));
    content.append(node('p', '', item.body));
    if (item.delivery.length) {
      const details = receipt(item);
      if (opened.has(item.id)) details.open = true;
      content.append(details);
    }
    article.append(avatar(item.from), content);
    log.append(article);
  }
  if (atBottom) scroller.scrollTop = scroller.scrollHeight;
}

let offline = false;
async function refresh() {
  const seq = ++revision;
  try {
    const latest = await request('rooms');
    const room = latest.rooms.find(r => r.id === location.hash.slice(1)) || latest.rooms[0];
    const next = room ? await request('history?room=' + encodeURIComponent(room.id)) : null;
    if (seq !== revision) return;
    const id = room?.id || '';
    const changed = id !== active;
    const rosterChanged = JSON.stringify(data.roster) !== JSON.stringify(latest.roster);
    const messagesChanged = changed || !thread || rosterChanged || JSON.stringify(thread) !== JSON.stringify(next);
    const roomsChanged = changed || JSON.stringify(data.rooms) !== JSON.stringify(latest.rooms);
    active = id;
    thread = next;
    Object.assign(data, latest);
    if (room) {
      if (!location.hash) window.history.replaceState(null, '', '#' + active);
      seen.set(active, thread.messages.length);
    }
    if (roomsChanged) showRooms();
    if (messagesChanged) {
      $('title').textContent = room?.name || 'Discussions';
      document.title = (room ? room.name + ' · ' : '') + 'Agent Mail';
      if (changed) closePanel();
      members();
      syncComposer();
      renderMessages(changed);
    }
    $('connection').textContent = 'Connected locally';
    document.body.classList.remove('offline');
    if (offline) warn();
    offline = false;
  } catch (err) {
    if (seq !== revision) return;
    offline = true;
    $('connection').textContent = 'Reconnecting…';
    document.body.classList.add('offline');
    warn('Unable to refresh. Your draft is still here. ' + err.message);
  }
}

function openDialog() {
  $('create').reset();
  $('createError').textContent = '';
  $('choices').replaceChildren();
  for (const agent of data.roster) {
    const label = node('label');
    const input = node('input');
    input.type = 'checkbox';
    input.name = 'members';
    input.value = agent.id;
    label.append(input, avatar(agent.id), document.createTextNode(agent.name), node('span', 'meta', agent.harness));
    $('choices').append(label);
  }
  if (!data.roster.length) $('createError').textContent = 'Add participants to identities.json first.';
  $('confirm').disabled = !data.roster.length;
  $('dialog').showModal();
  $('name').focus();
}
$('add').onclick = openDialog;
$('close').onclick = () => $('dialog').close();
$('create').onsubmit = async event => {
  event.preventDefault();
  $('confirm').disabled = true;
  try {
    const members = new FormData($('create')).getAll('members');
    const team = await request('rooms', { name: $('name').value, members });
    $('dialog').close();
    select(team.id);
  } catch (err) { $('createError').textContent = err.message; }
  finally { $('confirm').disabled = false; }
};
$('body').oninput = () => { draft().text = $('body').value; syncComposer(); };
$('body').onkeydown = event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    if (!event.repeat && !$('send').disabled) $('post').requestSubmit();
  }
};
$('cancelReply').onclick = () => quote(null);
$('post').onsubmit = async event => {
  event.preventDefault();
  if (!thread || sending || !draft().text.trim()) return;
  const room = active;
  const previous = pending.get(room);
  const { text, reply } = draft();
  const id = previous?.body === text && previous?.replyTo === reply ? previous.id : crypto.randomUUID();
  const payload = { room, body: text, replyTo: reply, id };
  pending.set(room, payload);
  sending = true;
  syncComposer();
  try {
    const result = await request('post', payload);
    pending.delete(room);
    drafts.delete(room);
    warn(result.failed.length ? 'Saved. Retry the missing deliveries below.' : '');
    await refresh();
    if (room === active) $('scroll').scrollTop = $('scroll').scrollHeight;
  } catch (err) {
    warn('Could not confirm delivery. Retry the same draft safely. ' + err.message);
  } finally {
    sending = false;
    syncComposer();
    if (room === active) $('body').focus();
  }
};
function closePanel() {
  $('members').classList.remove('open');
  $('people').setAttribute('aria-expanded', 'false');
}
$('people').onclick = () => $('people').setAttribute('aria-expanded', String($('members').classList.toggle('open')));
document.addEventListener('keydown', e => { if (e.key === 'Escape') closePanel(); });
window.addEventListener('hashchange', refresh);
await refresh();
setInterval(() => { if (!document.hidden) refresh(); }, 2500);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
