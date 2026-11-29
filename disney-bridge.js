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
  if (e.source !== window || e.data?.type !== 'watch-together-bridge-seek')
    return;
  if (!Number.isFinite(e.data.time) || e.data.time < 0) return;
  let ok = false;
  try {
    const mp = player();
    if (mp) {
      mp.seek(e.data.time * 1000);
      ok = true;
    }
  } catch {
    ok = false;
  }
  window.postMessage({ type: 'watch-together-seek-result', ok }, '*');
});
