// the cap is enforced by each client, not the server. A modified client can ignore it.
const MAX_ROOM = 20;
const RETRY_MIN = 2000;
const RETRY_MAX = 60000;

const isNetflix = location.hostname.endsWith('netflix.com');
let ws, room, heartbeat, ref = 0;
let ignoreUntil = 0;
let myName = 'Guest';
const myId = crypto.randomUUID();
let online = {};
let joinRef;
let state = 'connecting'; // connecting | online | offline | full
let retry = RETRY_MIN;
let retryTimer;
let lastChat = 0;
let seekTimer;

const video = () => document.querySelector('video');

function push(sock, topic, event, payload) {
  if (sock?.readyState === WebSocket.OPEN) {
    sock.send(JSON.stringify({ topic, event, payload, ref: String(++ref) }));
  }
}

const broadcast = (event, payload) =>
  push(ws, `realtime:${room}`, 'broadcast', { type: 'broadcast', event, payload });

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
  log.replaceChildren();
  chat.style.display = room ? 'block' : 'none';
  if (room) open();
}

function setState(next) {
  state = next;
  if (state !== 'online') online = {};
  renderOnline();
}

function open() {
  setState('connecting');
  const sock = new WebSocket(
    `${SUPABASE_URL.replace(/^http/, 'ws')}/realtime/v1/websocket?apikey=${SUPABASE_KEY}&vsn=1.0.0`,
  );
  ws = sock;
  sock.onopen = () => {
    push(sock, `realtime:${room}`, 'phx_join', {
      config: { broadcast: { self: false }, presence: { enabled: true, key: myId } },
    });
    joinRef = String(ref);
    heartbeat = setInterval(() => push(sock, 'phoenix', 'heartbeat', {}), 25000);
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

function handle(msg) {
  if (msg.event === 'phx_reply' && msg.ref === joinRef && msg.payload.status !== 'ok') ws?.close();
  if (msg.event === 'presence_state') {
    const others = Object.keys(msg.payload).filter((key) => key !== myId);
    if (others.length >= MAX_ROOM) {
      disconnect();
      setState('full');
      return;
    }
    retry = RETRY_MIN;
    setState('online');
    addPresence(msg.payload);
    track();
  }
  if (msg.event === 'presence_diff') {
    for (const key of Object.keys(msg.payload.leaves ?? {})) delete online[key];
    addPresence(msg.payload.joins ?? {});
  }
  if (msg.event !== 'broadcast') return;
  const { event, payload } = msg.payload;
  if (event === 'sync') apply(payload);
  if (event === 'chat') addLine(String(payload.name).slice(0, 30), String(payload.text).slice(0, 500));
}

function seek(time) {
  // Netflix crashes (M7375) when currentTime is set directly; use its player API.
  if (isNetflix) window.postMessage({ type: 'watch-together-seek', time }, '*');
  else video().currentTime = time;
}

function apply({ action, time }) {
  const v = video();
  if (!v || !['play', 'pause', 'seeked'].includes(action)) return;
  if (!Number.isFinite(time) || time < 0) return;
  ignoreUntil = Date.now() + 1000;
  if (Math.abs(v.currentTime - time) > 1) seek(time);
  if (action === 'play') v.play();
  if (action === 'pause') v.pause();
}

// Media events do not bubble, but capture on document sees every <video>, even ones added later.
for (const action of ['play', 'pause', 'seeked']) {
  document.addEventListener(
    action,
    (e) => {
      if (e.target.tagName !== 'VIDEO' || Date.now() < ignoreUntil) return;
      const send = () => broadcast('sync', { action, time: e.target.currentTime });
      // Scrubbing fires seeked many times a second; only the final position is sent.
      clearTimeout(seekTimer);
      if (action === 'seeked') seekTimer = setTimeout(send, 300);
      else send();
    },
    true,
  );
}

function addPresence(entries) {
  for (const [key, { metas }] of Object.entries(entries)) {
    online[key] = String(metas[0]?.name || 'Guest').slice(0, 30);
  }
  renderOnline();
}

const STATUS = {
  connecting: 'Connecting…',
  offline: 'Offline · retrying',
  full: `Room full · ${MAX_ROOM} max`,
};

function renderOnline() {
  const names = Object.values(online);
  title.textContent = STATUS[state] ?? `Chat · ${names.length} online`;
  people.textContent = names.join(', ');
  input.disabled = state !== 'online';
}

const chat = document.createElement('div');
chat.style.cssText =
  'position:fixed;right:16px;bottom:96px;width:280px;z-index:2147483647;display:none;' +
  'font:14px/1.625 system-ui,sans-serif;color:#ece9e3;background:rgba(24,24,31,.92);' +
  'border:1px solid rgba(255,255,255,.07);border-radius:10px;padding:10px 12px;' +
  'box-shadow:0 8px 32px rgba(0,0,0,.5)';

const MONO = 'font-family:ui-monospace,Menlo,monospace;text-transform:uppercase;';
const ACCENT = 'oklch(80% 0.25 285)';

const header = document.createElement('div');
header.style.cssText = 'display:flex;align-items:center;gap:8px';
const logo = document.createElement('img');
logo.src = chrome.runtime.getURL('icons/icon-32.png');
logo.alt = '';
logo.style.cssText = 'width:20px;height:20px';
const title = document.createElement('span');
title.style.cssText = `${MONO}letter-spacing:.18em;color:${ACCENT};flex:1`;
const toggle = document.createElement('button');
toggle.textContent = '–';
toggle.setAttribute('aria-label', 'Collapse chat');
toggle.setAttribute('aria-expanded', 'true');
toggle.style.cssText =
  'font:inherit;color:inherit;background:none;border:0;cursor:pointer;padding:0 6px';
header.append(logo, title, toggle);

const people = document.createElement('div');
people.style.cssText = 'color:rgba(236,233,227,.75);margin:6px 0 8px';

const body = document.createElement('div');
toggle.onclick = () => {
  const open = body.hidden;
  body.hidden = !open;
  toggle.textContent = open ? '–' : '+';
  toggle.setAttribute('aria-label', open ? 'Collapse chat' : 'Expand chat');
  toggle.setAttribute('aria-expanded', String(open));
};

const log = document.createElement('div');
log.style.cssText = 'max-height:220px;overflow-y:auto;margin-bottom:6px;word-wrap:break-word';
const input = document.createElement('input');
input.placeholder = 'Say something…';
input.maxLength = 500;
input.setAttribute('aria-label', 'Chat message');
input.style.cssText =
  'width:100%;box-sizing:border-box;padding:8px 10px;font:inherit;color:#ece9e3;' +
  `background:#21212a;border:1px solid rgba(255,255,255,.1);border-radius:6px;outline-color:${ACCENT}`;
body.append(people, log, input);
chat.append(header, body);

function addLine(name, text) {
  const line = document.createElement('div');
  const who = document.createElement('b');
  who.style.color = ACCENT;
  who.textContent = `${name}: `;
  line.append(who, text);
  log.append(line);
  while (log.childElementCount > 200) log.firstChild.remove();
  log.scrollTop = log.scrollHeight;
}

// Keep typing from reaching the player's shortcuts (space = pause, f = fullscreen).
for (const type of ['keydown', 'keyup', 'keypress']) {
  input.addEventListener(type, (e) => e.stopPropagation());
}
input.addEventListener('keydown', (e) => {
  const text = input.value.trim();
  if (e.key !== 'Enter' || e.isComposing || !text) return;
  // One message per second per person; a blocked message stays in the box to resend.
  if (Date.now() - lastChat < 1000) return;
  lastChat = Date.now();
  broadcast('chat', { name: myName, text });
  addLine(myName, text);
  input.value = '';
});

// In fullscreen only the fullscreen element renders, so the chat moves inside it.
const mount = () => {
  const fs = document.fullscreenElement;
  (fs && fs.tagName !== 'VIDEO' ? fs : document.body).append(chat);
};
document.addEventListener('fullscreenchange', mount);
mount();

// The room lives in this tab only, so other open streaming tabs are never synced or controlled.
const ROOM_CODE = /^[0-9a-f]{8}-[0-9a-f]{4}$/;

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (msg.join && ROOM_CODE.test(msg.join)) connect(msg.join);
  if (msg.leave) connect(null);
  reply({ room, state });
});

chrome.storage.local.get('name', (s) => (myName = s.name || 'Guest'));
chrome.storage.onChanged.addListener((changes) => {
  if (!changes.name) return;
  myName = changes.name.newValue || 'Guest';
  track();
});
