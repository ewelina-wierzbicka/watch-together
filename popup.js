// No 0/O, 1/I/L: codes get read aloud and retyped. 31^8 ≈ 8.5e11 codes, unguessable for friends' rooms.
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const ROOM_CODE = /^[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/;
// Shown as a placeholder, so it must never be a real room: everyone trying it would meet there.
const EXAMPLE_CODE = 'K7Q4-M2XP';

const $ = (id) => document.getElementById(id);
const nameInput = $('name');
const codeInput = $('code');
let tabId;
let current = {};

function newCode() {
  const n = crypto.getRandomValues(new Uint32Array(8));
  const s = Array.from(n, (v) => ALPHABET[v % ALPHABET.length]).join('');
  const code = `${s.slice(0, 4)}-${s.slice(4)}`;
  return code === EXAMPLE_CODE ? newCode() : code;
}

function normalize(raw) {
  const s = raw.toUpperCase().replace(/[^0-9A-Z]/g, '');
  return s.length > 4 ? `${s.slice(0, 4)}-${s.slice(4, 8)}` : s;
}

// The pill is a live region: only touch it on a real change, or screen readers re-announce it.
function setPill(tone, text) {
  if ($('pill').dataset.tone !== tone) $('pill').dataset.tone = tone;
  if ($('pill-text').textContent !== text) $('pill-text').textContent = text;
}

function show(screen) {
  const previous = document.body.dataset.screen;
  document.body.dataset.screen = screen;
  for (const s of ['none', 'ready', 'room'])
    $(`screen-${s}`).hidden = s !== screen;
  if (previous && previous !== screen)
    $(`screen-${screen}`).querySelector('h1').focus();
}

function announce(text) {
  $('announce').textContent = '';
  setTimeout(() => ($('announce').textContent = text), 50);
}

const SYNC_TEXT = {
  connecting: 'Connecting to the room…',
  offline: 'Offline. Retrying…',
};

const SUPPORT_EMAIL = 'midnightframeapp@gmail.com';
function updateReportLink() {
  const site = current.site ?? 'an unsupported site';
  const subject = `Watch Together: problem on ${site}`;
  const body = [
    'What happened?',
    '',
    '',
    '--- Details (filled in by the extension) ---',
    `Site: ${site}`,
    `Detected problems: ${current.problems?.join(', ') || 'none'}`,
    `Extension version: ${chrome.runtime.getManifest().version}`,
    `Browser: ${navigator.userAgent}`,
  ].join('\n');
  $('report').href =
    `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

function render(res) {
  current = res;
  updateReportLink();
  if (!res.room || res.state === 'full') {
    show('ready');
    setPill('ready', 'Ready');
    $('detected').textContent = `${res.site} tab detected. Ready to sync.`;
    if (res.state === 'full')
      $('error').textContent = 'That room is full: 20 people max.';
    return;
  }
  show('room');
  setPill(
    res.state === 'online' ? 'live' : 'idle',
    res.state === 'online' ? 'Live' : res.state,
  );
  $('sync-status').textContent =
    SYNC_TEXT[res.state] ?? `Synced with ${res.site}`;
  $('room-code').textContent = res.room;
  $('watching-label').textContent =
    `Watching now · ${(res.people ?? []).length}`;
  $('people').replaceChildren(...(res.people ?? []).map(person));
}

function person({ name, you }) {
  const li = document.createElement('li');
  li.className = you ? 'person person-you' : 'person';
  const avatar = document.createElement('div');
  avatar.className = 'avatar';
  avatar.setAttribute('aria-hidden', 'true');
  avatar.textContent = (name.trim()[0] ?? '?').toUpperCase();
  const label = document.createElement('span');
  label.className = 'person-name';
  label.textContent = name;
  const tag = document.createElement('span');
  tag.className = 'person-tag';
  tag.textContent = you ? 'You' : 'Connected';
  li.append(avatar, label, tag);
  return li;
}

async function send(msg) {
  try {
    render(await chrome.tabs.sendMessage(tabId, msg));
  } catch {
    show('none');
    setPill('idle', 'No player');
    current = {};
    updateReportLink();
  }
}

async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  tabId = tab?.id;
  const { name } = await chrome.storage.local.get('name');
  nameInput.value = name ?? '';
  await send({});
}

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg.update && sender.tab?.id === tabId) render(msg.update);
});

function saveName() {
  return chrome.storage.local.set({ name: nameInput.value.trim() });
}

nameInput.addEventListener('change', saveName);

codeInput.addEventListener('input', () => {
  codeInput.value = normalize(codeInput.value);
  $('error').textContent = '';
});

$('create').addEventListener('click', async () => {
  await saveName();
  send({ join: newCode(), name: nameInput.value.trim() });
});

async function join() {
  const code = normalize(codeInput.value);
  if (!ROOM_CODE.test(code)) {
    $('error').textContent =
      `Enter the 8-character code, like ${EXAMPLE_CODE}.`;
    codeInput.focus();
    return;
  }
  if (code === EXAMPLE_CODE) {
    $('error').textContent =
      "That's just an example. Ask your friend for their code.";
    codeInput.focus();
    return;
  }
  await saveName();
  send({ join: code, name: nameInput.value.trim() });
}
$('join').addEventListener('click', join);
codeInput.addEventListener('keydown', (e) => e.key === 'Enter' && join());

$('copy').addEventListener('click', async () => {
  await navigator.clipboard.writeText(current.room);
  const btn = $('copy');
  btn.dataset.copied = '';
  $('copy-icon').toggleAttribute('hidden', true);
  $('copied-icon').toggleAttribute('hidden', false);
  $('copy-text').textContent = 'Copied';
  announce('Room code copied');
  setTimeout(() => {
    delete btn.dataset.copied;
    $('copy-icon').toggleAttribute('hidden', false);
    $('copied-icon').toggleAttribute('hidden', true);
    $('copy-text').textContent = 'Copy';
  }, 1800);
});

$('leave').addEventListener('click', () => {
  codeInput.value = '';
  send({ leave: true });
});

const isMac =
  navigator.userAgentData?.platform === 'macOS' ||
  /Mac/.test(navigator.platform);
$('chat-hint').textContent =
  `${isMac ? 'Option' : 'Alt'}+Shift+C opens the chat on the video page.`;

init();
