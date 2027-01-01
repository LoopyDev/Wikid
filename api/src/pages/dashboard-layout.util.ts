import { BadRequestException } from '@nestjs/common';

// A dashboard page's layout: tiles on a grid 12 columns wide, each with a place, a size, a type and
// its settings. Kept on the page (Page.dashboard) as { tiles: [...] }, and checked here on the way
// in, so what's stored is always something the app can draw.

export const DASHBOARD_COLUMNS = 12;
export const DASHBOARD_MAX_TILES = 60;
const MAX_ROW = 500;
const MAX_HEIGHT = 24;
export const DASHBOARD_TILE_TYPES = ['database'] as const;
export type DashboardTileType = (typeof DASHBOARD_TILE_TYPES)[number];

export type DashboardTile = {
  id: string;
  type: DashboardTileType;
  x: number;
  y: number;
  w: number;
  h: number;
  config: Record<string, unknown>;
};
export type DashboardLayout = { tiles: DashboardTile[] };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TILE_ID = /^[A-Za-z0-9_-]{1,64}$/;

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const wholeNumberIn = (value: unknown, min: number, max: number) => Number.isInteger(value) && (value as number) >= min && (value as number) <= max;
const optionalUuid = (value: unknown) => value == null || (typeof value === 'string' && UUID.test(value));

// Each tile type's settings, kept to what it uses (a switch, so a type name from a request can't
// reach anything but these)
const configFor = (type: DashboardTileType, config: Record<string, unknown>, where: string): Record<string, unknown> => {
  switch (type) {
    // A database, and one of its saved views (none: its default)
    case 'database':
      if (!optionalUuid(config.databasePageId)) throw new BadRequestException(`${where}: databasePageId must be a page id`);
      if (!optionalUuid(config.viewId)) throw new BadRequestException(`${where}: viewId must be a view id`);
      return { databasePageId: config.databasePageId ?? null, viewId: config.viewId ?? null };
    default:
      throw new BadRequestException(`${where}: type must be one of ${DASHBOARD_TILE_TYPES.join(', ')}`);
  }
};

/** The layout as stored, from what was sent; a BadRequestException saying what's wrong otherwise. */
export function normalizeDashboardLayout(input: unknown): DashboardLayout {
  if (!isRecord(input) || !Array.isArray(input.tiles)) throw new BadRequestException('A dashboard layout is { tiles: [...] }');
  if (input.tiles.length > DASHBOARD_MAX_TILES) throw new BadRequestException(`A dashboard holds at most ${DASHBOARD_MAX_TILES} tiles`);
  const seen = new Set<string>();
  const tiles = input.tiles.map((tile, index): DashboardTile => {
    const where = `Tile ${index + 1}`;
    if (!isRecord(tile)) throw new BadRequestException(`${where} isn't a tile`);
    if (typeof tile.id !== 'string' || !TILE_ID.test(tile.id)) throw new BadRequestException(`${where}: id must be letters, digits, - or _`);
    if (seen.has(tile.id)) throw new BadRequestException(`${where}: another tile has the id ${tile.id}`);
    seen.add(tile.id);
    if (!DASHBOARD_TILE_TYPES.includes(tile.type as DashboardTileType)) {
      throw new BadRequestException(`${where}: type must be one of ${DASHBOARD_TILE_TYPES.join(', ')}`);
    }
    if (!wholeNumberIn(tile.w, 1, DASHBOARD_COLUMNS)) throw new BadRequestException(`${where}: w (width) must be 1 to ${DASHBOARD_COLUMNS} columns`);
    if (!wholeNumberIn(tile.x, 0, DASHBOARD_COLUMNS - (tile.w as number))) {
      throw new BadRequestException(`${where}: x must keep the tile inside the ${DASHBOARD_COLUMNS} columns`);
    }
    if (!wholeNumberIn(tile.y, 0, MAX_ROW)) throw new BadRequestException(`${where}: y (row) must be 0 to ${MAX_ROW}`);
    if (!wholeNumberIn(tile.h, 1, MAX_HEIGHT)) throw new BadRequestException(`${where}: h (height) must be 1 to ${MAX_HEIGHT} rows`);
    const type = tile.type as DashboardTileType;
    return {
      id: tile.id,
      type,
      x: tile.x as number,
      y: tile.y as number,
      w: tile.w as number,
      h: tile.h as number,
      config: configFor(type, isRecord(tile.config) ? tile.config : {}, where),
    };
  });
  return { tiles };
}

/** The layout with each tile's database swapped for its copy, where `copies` (original page id → copy's) has one. */
export function remapDashboardDatabases(layout: DashboardLayout, copies: Map<string, string>): DashboardLayout {
  return {
    tiles: layout.tiles.map((tile) => {
      const databasePageId = tile.config.databasePageId;
      if (tile.type !== 'database' || typeof databasePageId !== 'string' || !copies.has(databasePageId)) return tile;
      // A copied database's views are new ones: its default, then, not the original's view
      return { ...tile, config: { ...tile.config, databasePageId: copies.get(databasePageId), viewId: null } };
    }),
  };
}
