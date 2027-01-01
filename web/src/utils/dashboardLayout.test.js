import { describe, it, expect } from 'vitest';
import { addTile, compact, fitTile, moveTile, readingOrder, removeTile, resizeTile } from './dashboardLayout';

const t = (id, x, y, w, h) => ({ id, type: 'database', x, y, w, h, config: {} });
const where = (tiles) => Object.fromEntries(tiles.map((tile) => [tile.id, [tile.x, tile.y, tile.w, tile.h]]));
const overlapping = (tiles) => tiles.some((a, i) => tiles.some((b, j) => i !== j && a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h));

describe('a dashboard layout', () => {
  it('keeps a tile on the grid', () => {
    expect(fitTile(t('a', 10, -2, 6, 0))).toMatchObject({ x: 6, y: 0, w: 6, h: 1 });
    expect(fitTile(t('a', 0, 0, 20, 99))).toMatchObject({ w: 12, h: 24 });
  });

  it('moves tiles up to close gaps', () => {
    expect(where(compact([t('a', 0, 3, 4, 2), t('b', 0, 9, 4, 2)]))).toEqual({ a: [0, 0, 4, 2], b: [0, 2, 4, 2] });
  });

  it('a tile moved onto another pushes it down, and nothing overlaps', () => {
    const tiles = [t('a', 0, 0, 6, 3), t('b', 6, 0, 6, 3), t('c', 0, 3, 12, 2)];
    const moved = moveTile(tiles, 'b', 0, 0);
    expect(where(moved).b).toEqual([0, 0, 6, 3]);
    expect(where(moved).a).toEqual([0, 3, 6, 3]);
    expect(overlapping(moved)).toBe(false);
  });

  it('a tile dragged down over the one below changes places with it', () => {
    const moved = moveTile([t('a', 0, 0, 12, 2), t('b', 0, 2, 12, 2)], 'a', 0, 3);
    expect(where(moved)).toEqual({ a: [0, 2, 12, 2], b: [0, 0, 12, 2] });
  });

  it('moved down a row, a tile changes places with the one below it (the Down arrow)', () => {
    const tiles = [t('a', 0, 0, 12, 3), t('b', 0, 3, 12, 2)];
    expect(where(moveTile(tiles, 'a', 0, 1))).toEqual({ a: [0, 2, 12, 3], b: [0, 0, 12, 2] });
    // ...and moved up a row, back again
    expect(where(moveTile(moveTile(tiles, 'a', 0, 1), 'a', 0, 1))).toEqual({ a: [0, 0, 12, 3], b: [0, 3, 12, 2] });
  });

  it('keeps within what the server takes: 60 tiles, rows up to 500', () => {
    const full = Array.from({ length: 60 }, (_, i) => t(`t${i}`, 0, i, 1, 1));
    expect(addTile(full, t('more', 0, 0, 1, 1))).toHaveLength(60);
    expect(addTile([t('tall', 0, 490, 12, 24)], t('more', 0, 0, 1, 1))).toHaveLength(1);
    expect(fitTile(t('a', 0, 900, 1, 1)).y).toBe(500);
  });

  it('a wider or taller tile pushes the ones beside and below it out of the way', () => {
    const tiles = [t('a', 0, 0, 6, 2), t('b', 6, 0, 6, 2), t('c', 0, 2, 6, 2)];
    const wider = resizeTile(tiles, 'a', 12, 3);
    expect(where(wider).a).toEqual([0, 0, 12, 3]);
    expect(overlapping(wider)).toBe(false);
    // (No wider than the columns left of where it starts)
    expect(where(resizeTile(tiles, 'b', 12, 2)).b).toEqual([6, 0, 6, 2]);
  });

  it('adds a tile at the bottom, and closes up when one goes', () => {
    const tiles = addTile([t('a', 0, 0, 12, 3)], t('n', 0, 0, 6, 4));
    expect(where(tiles).n).toEqual([0, 3, 6, 4]);
    expect(where(removeTile(tiles, 'a')).n).toEqual([0, 0, 6, 4]);
  });

  it('reads top to bottom, left to right (the order a phone shows them in)', () => {
    expect(readingOrder([t('c', 0, 5, 1, 1), t('b', 6, 0, 1, 1), t('a', 0, 0, 1, 1)]).map((tile) => tile.id)).toEqual(['a', 'b', 'c']);
  });
});
