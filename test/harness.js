// Shared by the test pages. Load before the script under test: it stands in for config.js and
// the chrome API. The title becomes PASS or FAIL: <reason>.
const SUPABASE_URL = 'https://example.invalid',
  SUPABASE_KEY = 'x';
let listener;
window.chrome = {
  runtime: {
    getURL: (p) => p,
    onMessage: { addListener: (f) => (listener = f) },
  },
};

const expect = (cond, why) => {
  if (!cond) throw new Error(why);
};
const steps = [];
const then = (ms, fn) => steps.push([ms, fn]);
async function run() {
  try {
    for (const [ms, fn] of steps) {
      await new Promise((r) => setTimeout(r, ms));
      fn();
    }
    document.title = 'PASS';
  } catch (e) {
    document.title = 'FAIL: ' + e.message;
  }
}

// content.js helpers: what it sent, and messages as if from the room.
const sent = [];
const syncs = () =>
  sent.filter((m) => m.payload?.event === 'sync').map((m) => m.payload.payload);
const fromRoom = (payload) =>
  handle({ event: 'broadcast', payload: { event: 'sync', payload } });
// Join a room as the popup would, with the socket swapped for one that records.
function joinRoom() {
  listener({ join: 'ABCD-EFGH', name: 'Maja' }, {}, () => {});
  ws.onclose = null;
  ws.close();
  ws = {
    readyState: WebSocket.OPEN,
    send: (m) => sent.push(JSON.parse(m)),
    close() {},
  };
}
