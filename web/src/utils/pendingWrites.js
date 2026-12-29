// How many of this window's changes are still on their way to the server: write requests not yet
// answered, and live-document changes the server hasn't confirmed. Shown on the page as
// <html data-pending-writes="…">, so the browser tests can wait for everything to be saved instead
// of pausing for a guessed time. Nothing in the app reads it.

let requests = 0;
const unconfirmed = new Map();

const show = () => {
  if (typeof document === 'undefined') return;
  let total = requests;
  unconfirmed.forEach((count) => {
    total += count;
  });
  document.documentElement.dataset.pendingWrites = String(total);
};

/** A write request is on its way; call what this returns once it's answered (or failed). */
export const beginWrite = () => {
  requests += 1;
  show();
  let finished = false;
  return () => {
    if (finished) return;
    finished = true;
    requests -= 1;
    show();
  };
};

/** How many of a live document's changes (`key`: its provider) the server hasn't confirmed yet. */
export const setUnconfirmedChanges = (key, count) => {
  if (count > 0) unconfirmed.set(key, count);
  else unconfirmed.delete(key);
  show();
};

show();
