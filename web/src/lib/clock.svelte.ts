// Shared ticking clock so relative times ("3m ago") stay fresh.
export const clock = $state({ now: Date.now() });

setInterval(() => {
  clock.now = Date.now();
}, 30_000);
