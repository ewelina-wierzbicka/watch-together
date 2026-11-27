window.addEventListener('message', (e) => {
  if (e.source !== window || e.data?.type !== 'watch-together-seek') return;
  if (!Number.isFinite(e.data.time) || e.data.time < 0) return;
  // Netflix's private player API can change without notice; report back so the
  // content script can tell the user instead of failing silently.
  let ok = false;
  try {
    const vp =
      window.netflix?.appContext?.state?.playerApp?.getAPI?.().videoPlayer;
    const player = vp?.getVideoPlayerBySessionId(
      vp.getAllPlayerSessionIds()[0],
    );
    if (player) {
      player.seek(e.data.time * 1000);
      ok = true;
    }
  } catch {
    ok = false;
  }
  window.postMessage({ type: 'watch-together-seek-result', ok }, '*');
});
