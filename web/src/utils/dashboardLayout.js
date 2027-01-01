// A dashboard's tiles on its grid: 12 columns wide, rows of a set height. Each tile is
// { id, type, x, y, w, h, config } (x and w in columns, y and h in rows, from 0). Moving or resizing
// a tile pushes any it lands on down out of its way, then every tile moves up as far as it can, so
// the layout never has gaps or overlaps. The server checks the same limits (dashboard-layout.util.ts).

export const COLUMNS = 12;
export const MAX_HEIGHT = 24;
export const MAX_ROW = 500;
export const MAX_TILES = 60;

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** A tile kept to the grid: whole numbers, inside the columns, at least one cell. */
export const fitTile = (tile) => {
  const w = clamp(Math.round(tile.w) || 1, 1, COLUMNS);
  const h = clamp(Math.round(tile.h) || 1, 1, MAX_HEIGHT);
  return { ...tile, w, h, x: clamp(Math.round(tile.x) || 0, 0, COLUMNS - w), y: clamp(Math.round(tile.y) || 0, 0, MAX_ROW) };
};

/** Each tile moved up as far as it can go without overlapping one above it (top to bottom, left to right). */
export const compact = (tiles) => {
  const placed = [];
  for (const tile of readingOrder(tiles)) {
    let y = tile.y;
    while (y > 0 && !placed.some((other) => overlaps({ ...tile, y: y - 1 }, other))) y -= 1;
    placed.push({ ...tile, y });
  }
  // Back in the order they came
  return tiles.map((tile) => placed.find((p) => p.id === tile.id));
};

// `moved` where it's been put; each other tile, top to bottom, pushed down below whatever it lands on
const makeRoomFor = (tiles, moved) => {
  const placed = [moved];
  for (const tile of readingOrder(tiles.filter((t) => t.id !== moved.id))) {
    const next = { ...tile };
    let blocker = placed.find((other) => overlaps(next, other));
    while (blocker) {
      next.y = blocker.y + blocker.h;
      blocker = placed.find((other) => overlaps(next, other));
    }
    placed.push(next);
  }
  return tiles.map((tile) => placed.find((p) => p.id === tile.id));
};

/** The tiles with `id` at column x, row y; the rest moved out of its way. */
export const moveTile = (tiles, id, x, y) => {
  const tile = tiles.find((t) => t.id === id);
  if (!tile) return tiles;
  let moved = fitTile({ ...tile, x, y: Math.min(y, MAX_ROW) });
  let others = tiles;
  // Moved down onto a tile that was below it: the two change places (that one up to where this
  // started, this one under it). Moved down without that, the gaps would just close back up.
  if (moved.y > tile.y) {
    const below = readingOrder(tiles.filter((t) => t.id !== id && t.y > tile.y && overlaps(moved, t)))[0];
    if (below) {
      others = tiles.map((t) => (t.id === below.id ? { ...t, y: tile.y } : t));
      moved = { ...moved, y: tile.y + below.h };
    }
  }
  return compact(makeRoomFor(others, moved));
};

/** The tiles with `id` w columns wide and h rows tall; the rest moved out of its way. */
export const resizeTile = (tiles, id, w, h) => {
  const tile = tiles.find((t) => t.id === id);
  if (!tile) return tiles;
  const resized = fitTile({ ...tile, w: Math.min(w, COLUMNS - tile.x), h });
  return compact(makeRoomFor(tiles, resized));
};

/** Whether another tile fits: no more than the server takes (60 tiles, the last starting by row 500). */
export const roomForAnother = (tiles) => tiles.length < MAX_TILES && bottomOf(tiles) <= MAX_ROW;
const bottomOf = (tiles) => tiles.reduce((most, t) => Math.max(most, t.y + t.h), 0);

/** A new tile w × h, put at the bottom, at the left (the tiles as they were, if there's no room). */
export const addTile = (tiles, tile) => (roomForAnother(tiles) ? [...tiles, fitTile({ x: 0, ...tile, y: bottomOf(tiles) })] : tiles);

export const removeTile = (tiles, id) => compact(tiles.filter((t) => t.id !== id));

/** Top to bottom, left to right: the order a phone shows them in, one under another. */
export function readingOrder(tiles) {
  return [...tiles].sort((a, b) => a.y - b.y || a.x - b.x);
}

/** An id no tile has yet. */
export const newTileId = (tiles) => {
  let id;
  do id = `t${Math.random().toString(36).slice(2, 10)}`;
  while (tiles.some((t) => t.id === id));
  return id;
};
