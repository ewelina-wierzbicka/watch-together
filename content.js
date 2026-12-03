// the cap is enforced by each client, not the server. A modified client can ignore it.
const MAX_ROOM = 20;
const RETRY_MIN = 2000;
const RETRY_MAX = 60000;

const isNetflix = location.hostname.endsWith('netflix.com');
const isDisney =
  location.hostname.endsWith('disneyplus.com') ||
  globalThis.WT_TEST_DISNEY === true;

// Where a site's player keeps its own clock (Disney+), a bridge script in the page publishes
// the movie's real time here; the <video> element's own time would be meaningless to others.
const bridgeTime = () =>
  isDisney ? document.documentElement.dataset.wtTime : undefined;
const onBridge = () => bridgeTime() !== undefined;
function position(v) {
  const t = bridgeTime();
  return !isDisney ? v.currentTime : t === undefined ? NaN : Number(t);
}
let ws,
  room,
  heartbeat,
  ref = 0;
let myName = 'Guest';
const myId = crypto.randomUUID();
let online = {};
let joinRef;
let state = 'connecting'; // connecting | online | offline | full
let retry = RETRY_MIN;
let retryTimer;
let lastChat = 0;
let view = 'open'; // open | min | closed
let unread = 0;
let problems = new Set();

// The movie is the largest video on the page; hover previews and trailers are smaller.
function video() {
  let best = null;
  let bestArea = -1;
  for (const v of document.querySelectorAll('video')) {
    const area = v.clientWidth * v.clientHeight;
    if (area > bestArea) {
      best = v;
      bestArea = area;
    }
  }
  return best;
}

function push(sock, topic, event, payload) {
  if (sock?.readyState === WebSocket.OPEN) {
    sock.send(JSON.stringify({ topic, event, payload, ref: String(++ref) }));
  }
}

const broadcast = (event, payload) =>
  push(ws, `realtime:${room}`, 'broadcast', {
    type: 'broadcast',
    event,
    payload,
  });

const track = () =>
  push(ws, `realtime:${room}`, 'presence', {
    type: 'presence',
    event: 'track',
    payload: { name: myName },
  });

function disconnect() {
  clearInterval(heartbeat);
  clearTimeout(retryTimer);
  const sock = ws;
  ws = null;
  sock?.close();
}

function connect(newRoom) {
  disconnect();
  room = newRoom;
  retry = RETRY_MIN;
  ui.log.replaceChildren();
  problems = new Set();
  unread = 0;
  view = 'open';
  clearTimeout(sendTimer);
  unlock();
  if (room) {
    open();
  }
  render();
}

function setState(next) {
  state = next;
  if (state !== 'online') online = {};
  render();
}

function open() {
  setState('connecting');
  const sock = new WebSocket(
    `${SUPABASE_URL.replace(/^http/, 'ws')}/realtime/v1/websocket?apikey=${SUPABASE_KEY}&vsn=1.0.0`,
  );
  ws = sock;
  sock.onopen = () => {
    push(sock, `realtime:${room}`, 'phx_join', {
      config: {
        broadcast: { self: false },
        presence: { enabled: true, key: myId },
      },
    });
    joinRef = String(ref);
    heartbeat = setInterval(
      () => push(sock, 'phoenix', 'heartbeat', {}),
      25000,
    );
  };
  sock.onmessage = (e) => {
    try {
      handle(JSON.parse(e.data));
    } catch {
      // Malformed frame from a peer: drop it.
    }
  };
  // Backoff doubles up to a minute, so a full or down server is not hammered.
  sock.onclose = () => {
    if (ws !== sock) return;
    clearInterval(heartbeat);
    setState('offline');
    retryTimer = setTimeout(() => ws === sock && open(), retry);
    retry = Math.min(retry * 2, RETRY_MAX);
  };
}

const cleanName = (name) => String(name || 'Guest').slice(0, 30);

// online: tab key -> { name, refs }. One person can hold several connections for a moment
// (a reconnect overlaps the old one), so they only leave when their last connection does.
function addConnections(entries) {
  const arrived = [];
  for (const [key, { metas }] of Object.entries(entries)) {
    const person = online[key] ?? { name: 'Guest', refs: new Set() };
    const isNew = !online[key];
    for (const meta of metas ?? []) {
      person.refs.add(meta.phx_ref);
      person.name = cleanName(meta.name);
    }
    online[key] = person;
    if (isNew && key !== myId) arrived.push({ key, name: person.name });
  }
  return arrived;
}

function removeConnections(entries) {
  const departed = [];
  for (const [key, { metas }] of Object.entries(entries)) {
    const person = online[key];
    if (!person) continue;
    for (const meta of metas ?? []) person.refs.delete(meta.phx_ref);
    if (person.refs.size === 0) {
      if (key !== myId) departed.push(person.name);
      delete online[key];
    }
  }
  return departed;
}

function handle(msg) {
  if (
    msg.event === 'phx_reply' &&
    msg.ref === joinRef &&
    msg.payload.status !== 'ok'
  )
    ws?.close();
  if (msg.event === 'presence_state') {
    const others = Object.keys(msg.payload).filter((key) => key !== myId);
    if (others.length >= MAX_ROOM) {
      disconnect();
      setState('full');
      return;
    }
    retry = RETRY_MIN;
    online = {};
    addConnections(msg.payload);
    setState('online');
    track();
  }
  if (msg.event === 'presence_diff') {
    // Joins before leaves, as Phoenix does: an update's new connection lands before its old one goes.
    const arrived = addConnections(msg.payload.joins ?? {});
    const departed = removeConnections(msg.payload.leaves ?? {});
    for (const { name } of arrived) addNotice(`${name} joined the room`);
    if (arrived.length && isCatchUpResponder(arrived)) {
      for (const { key } of arrived) sendStateTo(key);
    }
    for (const name of departed) addNotice(`${name} left the room`);
    render();
  }
  if (msg.event !== 'broadcast') return;
  const { event, payload } = msg.payload;
  if (event === 'sync' && (!payload.to || payload.to === myId)) apply(payload);
  if (event === 'chat')
    addMessage(
      cleanName(payload.name),
      String(payload.text).slice(0, 500),
      false,
    );
}

function isCatchUpResponder(arrived) {
  const newcomers = new Set(arrived.map((a) => a.key));
  const members = [myId, ...Object.keys(online)].filter(
    (k) => !newcomers.has(k),
  );
  return members.sort()[0] === myId;
}

let catchUps = [];
function sendStateTo(key) {
  const now = Date.now();
  catchUps = catchUps.filter((t) => now - t < 60000);
  if (catchUps.length >= 10) return;
  const v = video();
  if (v && sendState(v, key)) catchUps.push(now);
}

function seekBroken() {
  reportProblem(
    `${site}-seek`,
    `Jumping in the video isn't working on ${site} right now. Play and pause still sync.`,
    { broken: true },
  );
}

function seek(v, time) {
  if (isNetflix) {
    window.postMessage({ type: 'watch-together-seek', time }, '*');
  } else if (onBridge()) {
    window.postMessage(
      { type: 'watch-together-bridge-seek', time, paused: target?.paused },
      '*',
    );
  } else {
    try {
      v.currentTime = time;
    } catch {
      seekBroken();
    }
  }
}

// ---------- Sync ----------

const SETTLE_LIMIT = 8000;
let target = null; // { paused, time, at, since, stateAt, placeAt } while locked
let settleTimer;
let sendTimer;

function sendState(v, to) {
  const time = position(v);
  if (!Number.isFinite(time)) return false;
  broadcast('sync', { paused: v.paused, time, ...(to && { to }) });
  return true;
}

const targetNow = () =>
  target.time + (target.paused ? 0 : (Date.now() - target.at) / 1000);

const slowSite = () => isNetflix || onBridge();
const slack = (paused) => (paused ? 0.5 : slowSite() ? 2 : 1);

function unlock() {
  target = null;
  clearInterval(settleTimer);
}

function setPlaying(v, playing) {
  if (onBridge()) {
    window.postMessage(
      {
        type: 'watch-together-bridge-control',
        action: playing ? 'play' : 'pause',
      },
      '*',
    );
    return;
  }
  if (!playing) {
    v.pause();
    return;
  }
  v.play()?.catch?.(() =>
    reportProblem(
      'autoplay',
      'Chrome blocked the video from starting. Click the video once, and it will follow the room from then on.',
    ),
  );
}

function apply(msg) {
  if (typeof msg.paused !== 'boolean') return;
  if (!Number.isFinite(msg.time) || msg.time < 0) return;
  const v = video();
  if (!v) {
    reportProblem(
      'no-video',
      "No video found on this page, so it can't follow the room. Open the movie in this tab.",
    );
    return;
  }
  const here = position(v);
  const jump =
    Number.isFinite(here) && Math.abs(here - msg.time) > slack(msg.paused);
  clearTimeout(sendTimer);
  const now = Date.now();
  target = {
    paused: msg.paused,
    time: msg.time,
    at: now,
    since: 0,
    stateAt: now,
    placeAt: now,
  };
  if (msg.paused) setPlaying(v, false);
  if (jump) seek(v, targetNow());
  if (!msg.paused) setPlaying(v, true);
  clearInterval(settleTimer);
  settleTimer = setInterval(() => checkArrival(v), 250);
  checkArrival(v);
}

function checkArrival(v) {
  if (!target) return;
  const now = Date.now();
  const here = position(v);
  const off = Number.isFinite(here) ? here - targetNow() : 0;
  const stateOk = v.paused === target.paused;
  const placeOk = !v.seeking && Math.abs(off) <= slack(target.paused);
  if (stateOk && placeOk) {
    target.since ||= now;
    if (now - target.since >= 500) unlock();
    return;
  }
  target.since = 0;
  if (now - target.at > SETTLE_LIMIT) {
    if (!placeOk) seekBroken();
    unlock();
    return;
  }
  if (!stateOk && now - target.stateAt > 700) {
    target.stateAt = now;
    setPlaying(v, !target.paused);
  }
  if (!placeOk && !v.seeking && now - target.placeAt > 2500) {
    target.placeAt = now;
    seek(v, targetNow());
  }
}

function onMedia(e) {
  const v = e.target;
  if (!room || v.tagName !== 'VIDEO' || v !== video()) return;
  if (target) {
    checkArrival(v);
    return;
  }
  clearTimeout(sendTimer);
  sendTimer = setTimeout(() => {
    if (!target) sendState(v);
  }, 300);
}

for (const type of ['play', 'pause', 'seeked'])
  document.addEventListener(type, onMedia, true);

// ---------- Chat window ----------

// Fonts must be declared on the page: @font-face inside a shadow root is ignored.
const fontFace = document.createElement('style');
fontFace.textContent = [
  ['MFWT Sans', 'fonts/dm-sans.woff2', '100 1000'],
  ['MFWT Mono', 'fonts/dm-mono-400.woff2', '400'],
  ['MFWT Mono', 'fonts/dm-mono-500.woff2', '500'],
]
  .map(
    ([family, file, weight]) =>
      `@font-face{font-family:'${family}';font-weight:${weight};src:url(${chrome.runtime.getURL(file)}) format('woff2')}`,
  )
  .join('');
document.documentElement.append(fontFace);

const ICONS = {
  mark: '<svg width="22" height="22" viewBox="0 0 26 26" fill="none" aria-hidden="true"><defs><mask id="mfwt"><rect width="26" height="26" fill="#000"/><circle cx="13" cy="13" r="6.4" fill="#fff"/><circle cx="16.9" cy="10.2" r="5.6" fill="#000"/></mask></defs><rect x="1.4" y="1.4" width="23.2" height="23.2" rx="6.4" stroke="#b39cff" stroke-width="1.3"/><g fill="#b39cff" opacity="0.5"><rect x="3.9" y="7.2" width="1.6" height="2.4" rx="0.7"/><rect x="3.9" y="11.8" width="1.6" height="2.4" rx="0.7"/><rect x="3.9" y="16.4" width="1.6" height="2.4" rx="0.7"/><rect x="20.5" y="7.2" width="1.6" height="2.4" rx="0.7"/><rect x="20.5" y="11.8" width="1.6" height="2.4" rx="0.7"/><rect x="20.5" y="16.4" width="1.6" height="2.4" rx="0.7"/></g><rect width="26" height="26" fill="#b39cff" mask="url(#mfwt)"/></svg>',
  min: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M5 18h14"/></svg>',
  expand:
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 15l6-6 6 6"/></svg>',
  close:
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  send: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg>',
  bubble:
    '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/></svg>',
};

const host = document.createElement('div');
const shadow = host.attachShadow({ mode: 'closed' });
shadow.innerHTML = `
<link rel="stylesheet" href="${chrome.runtime.getURL('chat.css')}" />
<div class="wrap" hidden>
  <section class="window" aria-labelledby="mfwt-title">
    <div class="head">
      ${ICONS.mark}
      <div class="titles">
        <h2 class="title" id="mfwt-title">Room chat</h2>
        <span class="label sep" aria-hidden="true">·</span>
        <span class="label sub" data-sub></span>
      </div>
      <span class="new mono" data-new hidden></span>
      <button type="button" class="ib" data-min aria-label="Minimize chat" aria-expanded="true">${ICONS.min}</button>
      <button type="button" class="ib" data-close aria-label="Close chat">${ICONS.close}</button>
    </div>
    <div data-body>
      <div class="log" data-log role="log" aria-live="polite" aria-label="Messages" tabindex="0"></div>
      <form class="compose" data-form>
        <input type="text" data-input aria-label="Message the room" aria-keyshortcuts="Alt+Shift+C" placeholder="Message the room" maxlength="500" autocomplete="off" />
        <button type="submit" class="send" data-send aria-label="Send message">${ICONS.send}</button>
      </form>
    </div>
  </section>
  <button type="button" class="fab" data-fab aria-label="Open room chat" hidden>${ICONS.bubble}<span class="dot"></span></button>
  <div class="sr" data-status role="status"></div>
</div>`;

const q = (sel) => shadow.querySelector(sel);
const ui = {
  wrap: q('.wrap'),
  window: q('.window'),
  sub: q('[data-sub]'),
  sep: q('.sep'),
  newPill: q('[data-new]'),
  min: q('[data-min]'),
  close: q('[data-close]'),
  body: q('[data-body]'),
  log: q('[data-log]'),
  form: q('[data-form]'),
  input: q('[data-input]'),
  send: q('[data-send]'),
  fab: q('[data-fab]'),
  status: q('[data-status]'),
};

const STATUS = {
  connecting: 'Connecting…',
  offline: 'Reconnecting…',
  full: 'Room full',
};
let lastStatus = '';

function render() {
  notifyPopup();
  ui.wrap.hidden = !room;
  const count = Object.keys(online).length;
  const status = STATUS[state];
  ui.sub.textContent = status ?? `${count} watching`;
  const crowded = view === 'min' && unread > 0 && !status;
  ui.sub.hidden = ui.sep.hidden = crowded;

  if ((status ?? 'Connected') !== lastStatus) {
    lastStatus = status ?? 'Connected';
    ui.status.textContent = room ? `Room chat: ${lastStatus}` : '';
  }

  ui.input.disabled = state !== 'online';
  ui.send.disabled = state !== 'online';
  ui.input.placeholder = status ?? 'Message the room';

  ui.window.hidden = view === 'closed';
  ui.fab.hidden = !(view === 'closed' && unread);
  ui.body.hidden = view !== 'open';
  ui.newPill.hidden = !(view === 'min' && unread);
  ui.newPill.textContent = `${unread} new`;
  ui.fab.setAttribute(
    'aria-label',
    unread ? `Open room chat, ${unread} new` : 'Open room chat',
  );

  const minimized = view === 'min';
  ui.min.innerHTML = minimized ? ICONS.expand : ICONS.min;
  ui.min.setAttribute(
    'aria-label',
    minimized ? 'Expand chat' : 'Minimize chat',
  );
  ui.min.setAttribute('aria-expanded', String(!minimized));
}

function setView(next, focusTarget) {
  view = next;
  if (view === 'open') unread = 0;
  render();
  if (view === 'open') ui.log.scrollTop = ui.log.scrollHeight;
  focusTarget?.focus();
}

ui.min.addEventListener('click', () =>
  setView(view === 'min' ? 'open' : 'min', ui.min),
);
ui.close.addEventListener('click', () => {
  ui.close.blur();
  setView('closed');
});

document.addEventListener(
  'keydown',
  (e) => {
    if (
      !room ||
      !e.altKey ||
      !e.shiftKey ||
      e.ctrlKey ||
      e.metaKey ||
      e.code !== 'KeyC'
    )
      return;
    e.preventDefault();
    e.stopPropagation();
    setView('open', ui.input.disabled ? ui.log : ui.input);
  },
  true,
);
ui.fab.addEventListener('click', () => setView('open', ui.input));

const time = () =>
  new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

function appendToLog(el) {
  const atBottom =
    ui.log.scrollHeight - ui.log.scrollTop - ui.log.clientHeight < 40;
  ui.log.append(el);
  while (ui.log.childElementCount > 200) ui.log.firstElementChild.remove();
  if (atBottom) ui.log.scrollTop = ui.log.scrollHeight;
}

function reportProblem(key, text, { broken = false } = {}) {
  if (problems.has(key)) return;
  problems.add(key);
  addNotice(broken ? `${text} Report it from the extension's popup.` : text);
  if (view !== 'open') unread++;
  render();
}

function addNotice(text) {
  const el = document.createElement('div');
  el.className = 'label notice';
  el.textContent = text;
  appendToLog(el);
}

function addMessage(name, text, mine) {
  const el = document.createElement('div');
  el.className = mine ? 'msg me' : 'msg';
  const meta = document.createElement('div');
  meta.className = 'meta';
  meta.textContent = `${mine ? 'You' : name} · ${time()}`;
  const body = document.createElement('div');
  body.className = 'text';
  body.textContent = text;
  el.append(meta, body);
  appendToLog(el);
  if (!mine && view !== 'open') {
    unread++;
    render();
  }
}

// Keep typing from reaching the player's shortcuts (space = pause, f = fullscreen).
for (const type of ['keydown', 'keyup', 'keypress']) {
  ui.input.addEventListener(type, (e) => e.stopPropagation());
}
ui.form.addEventListener('submit', (e) => {
  e.preventDefault();
  const text = ui.input.value.trim();
  if (!text || state !== 'online') return;
  // One message per second per person; a blocked message stays in the box to resend.
  if (Date.now() - lastChat < 1000) return;
  lastChat = Date.now();
  broadcast('chat', { name: myName, text });
  addMessage(myName, text, true);
  ui.input.value = '';
});

// In fullscreen only the fullscreen element renders, so the chat moves inside it.
const mount = () => {
  const fs = document.fullscreenElement;
  (fs && fs.tagName !== 'VIDEO' ? fs : document.body).append(host);
};
document.addEventListener('fullscreenchange', mount);
mount();

// ---------- Popup messages ----------

// The room lives in this tab only, so other open streaming tabs are never synced or controlled.
const ROOM_CODE = /^[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/;

const SITES = {
  'netflix.com': 'Netflix',
  'disneyplus.com': 'Disney+',
  'primevideo.com': 'Prime Video',
  'hbomax.com': 'HBO Max',
  'youtube.com': 'YouTube',
};
const site =
  Object.entries(SITES).find(([h]) => location.hostname.endsWith(h))?.[1] ??
  'Player';

// The name travels with the join message, so each tab keeps its own: two rooms, two names.
chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg.join && ROOM_CODE.test(msg.join) && msg.join !== 'K7Q4-M2XP') {
    myName = cleanName(msg.name);
    connect(msg.join);
  }
  if (msg.leave) connect(null);
  reply(snapshot());
});

function snapshot() {
  const people = Object.entries(online).map(([key, p]) => ({
    name: p.name,
    you: key === myId,
  }));
  return { room, state, site, people, problems: [...problems] };
}

function notifyPopup() {
  try {
    chrome.runtime.sendMessage({ update: snapshot() }).catch(() => {});
  } catch {
    // Orphaned script: the popup belongs to the new copy now.
  }
}
