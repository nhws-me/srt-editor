/** Play the bundled completion chime `times` times (1 per file, 2 when batch completes). */
export function playAlignNotificationSound(times = 1): void {
  try {
    const count = Math.max(1, Math.min(3, times));
    for (let i = 0; i < count; i++) {
      window.setTimeout(() => {
        try {
          const audio = new Audio("/bright-notification.mp3");
          audio.volume = 0.8;
          void audio.play().catch(() => {});
        } catch {
          /* ignore */
        }
      }, i * 500);
    }
  } catch {
    /* ignore in non-browser test environments */
  }
}
