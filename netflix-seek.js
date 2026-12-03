window.addEventListener('message', (e) => {
  if (e.source !== window || e.data?.type !== 'watch-together-seek') return;
  if (!Number.isFinite(e.data.time) || e.data.time < 0) return;
  try {
    const vp =
      window.netflix?.appContext?.state?.playerApp?.getAPI?.().videoPlayer;
    vp?.getVideoPlayerBySessionId(vp.getAllPlayerSessionIds()[0])?.seek(
      e.data.time * 1000,
    );
  } catch {
    // Reported by the content script when the jump doesn't land.
  }
});
