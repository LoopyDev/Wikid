import { api } from '../api/client';
import { beginWrite } from './pendingWrites';

// Saving dashboard layouts: one dashboard's saves go to the server one after another, so an older
// one can't land after a newer one; and until the last has landed, its layout is kept here, so a
// dashboard opened again meanwhile shows it rather than what the server had before. Each save is
// the whole layout, the last one winning.

const queues = new Map(); // page id → the promise of its last save
const unsaved = new Map(); // page id → the layout on its way

/** The layout on its way to the server for `pageId`, if one is. */
export const layoutOnItsWay = (pageId) => unsaved.get(pageId) || null;

/** Saves `layout` as `pageId`'s, after any save of it already going; resolves to the saved layout. */
export function saveDashboardLayout(pageId, layout) {
  unsaved.set(pageId, layout);
  const finished = beginWrite();
  const previous = queues.get(pageId) || Promise.resolve();
  const saving = previous
    .catch(() => undefined)
    .then(() => api.updateDashboard(pageId, layout))
    .then((res) => res?.dashboard ?? layout)
    .finally(() => {
      finished();
      if (unsaved.get(pageId) === layout) unsaved.delete(pageId);
      if (queues.get(pageId) === saving) queues.delete(pageId);
    });
  queues.set(pageId, saving);
  return saving;
}
