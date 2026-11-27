const ROOM_CODE = /^[0-9a-f]{8}-[0-9a-f]{4}$/;
const nameInput = document.getElementById('name');
const roomInput = document.getElementById('room');
const status = document.getElementById('status');

// 48 random bits: unguessable, still short enough to paste into a chat.
const newCode = () => crypto.randomUUID().slice(0, 13);

async function toTab(msg) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  try {
    const { room, state } = await chrome.tabs.sendMessage(tab.id, msg);
    if (room) roomInput.value = room;
    status.textContent = !room
      ? 'Not in a room'
      : state === 'full'
        ? 'That room is full: 20 people max.'
        : 'In this room. Share the code.';
  } catch {
    status.textContent = 'Open Netflix, Disney+, Prime Video, Max or YouTube first.';
  }
}

chrome.storage.local.get('name', ({ name }) => (nameInput.value = name ?? ''));
nameInput.onchange = () => chrome.storage.local.set({ name: nameInput.value.trim() });
toTab({});

document.getElementById('create').onclick = () => {
  roomInput.value = newCode();
  toTab({ join: roomInput.value });
};

document.getElementById('join').onclick = () => {
  const code = roomInput.value.trim().toLowerCase();
  if (!ROOM_CODE.test(code)) {
    status.textContent = 'That is not a valid room code.';
    return;
  }
  toTab({ join: code });
};

document.getElementById('copy').onclick = async () => {
  await navigator.clipboard.writeText(roomInput.value);
  status.textContent = 'Code copied.';
};

document.getElementById('leave').onclick = () => {
  roomInput.value = '';
  toTab({ leave: true });
};
