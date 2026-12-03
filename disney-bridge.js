// Disney+ runs its own clock on top of the <video> element: the element's currentTime is not
// the movie's time, and setting it is overridden. This runs in the page's own world, where
// Disney+'s player object is visible, and bridges both to the content script.
const player = () => document.querySelector('disney-web-player')?.mediaPlayer;

// Publish the movie's real time as a page attribute the content script can read at once.
setInterval(() => {
  const ms = player()?.timeline?.info?.playheadPositionMs;
  if (Number.isFinite(ms))
    document.documentElement.dataset.wtTime = String(ms / 1000);
  else delete document.documentElement.dataset.wtTime;
}, 250);

window.addEventListener('message', (e) => {
  if (e.source !== window) return;
  const { type, time, paused, action } = e.data ?? {};
  if (
    type !== 'watch-together-bridge-seek' &&
    type !== 'watch-together-bridge-control'
  )
    return;
  const mp = player();
  if (!mp) return;
  try {
    if (type === 'watch-together-bridge-control') {
      if (action === 'play') mp.play();
      if (action === 'pause') mp.pause();
      return;
    }
    if (!Number.isFinite(time) || time < 0) return;
    mp.seek(time * 1000);
    if (paused) {
      const until = Date.now() + 2000;
      const repause = setInterval(() => {
        const now = player();
        if (now?.playbackStatus?.currentState === 'PLAYING') {
          now.pause();
          clearInterval(repause);
        } else if (Date.now() > until) clearInterval(repause);
      }, 50);
    }
  } catch {
    // the content script reports the jump not landing, and the chat shows
    // sync drifting.
  }
});
