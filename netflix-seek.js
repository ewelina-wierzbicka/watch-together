window.addEventListener('message', (e) => {
  if (e.source !== window || e.data?.type !== 'watch-together-seek') return;
  if (!Number.isFinite(e.data.time) || e.data.time < 0) return;
  const vp =
    window.netflix?.appContext?.state?.playerApp?.getAPI?.().videoPlayer;
  const player = vp?.getVideoPlayerBySessionId(vp.getAllPlayerSessionIds()[0]);
  player?.seek(e.data.time * 1000);
});
