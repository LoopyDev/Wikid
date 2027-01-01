import { describe, expect, it } from 'vitest';
import { normalizeDashboardLayout, remapDashboardDatabases } from '../src/pages/dashboard-layout.util';

const DB = '11111111-1111-4111-8111-111111111111';
const VIEW = '22222222-2222-4222-8222-222222222222';
const tile = (over: Record<string, unknown> = {}) => ({ id: 't1', type: 'database', x: 0, y: 0, w: 6, h: 4, config: { databasePageId: DB, viewId: VIEW }, ...over });

describe('a dashboard layout', () => {
  it('keeps what a tile needs, and drops anything else', () => {
    const layout = normalizeDashboardLayout({ tiles: [tile({ extra: 1, config: { databasePageId: DB, viewId: null, junk: true } })], other: 2 });
    expect(layout).toEqual({ tiles: [{ id: 't1', type: 'database', x: 0, y: 0, w: 6, h: 4, config: { databasePageId: DB, viewId: null } }] });
  });

  it('takes an empty dashboard, and a tile with no database chosen yet', () => {
    expect(normalizeDashboardLayout({ tiles: [] })).toEqual({ tiles: [] });
    expect(normalizeDashboardLayout({ tiles: [tile({ config: {} })] }).tiles[0].config).toEqual({ databasePageId: null, viewId: null });
  });

  it('refuses tiles off the grid, of no known type, or sharing an id', () => {
    const refuses = (tiles: unknown[], message: RegExp) => expect(() => normalizeDashboardLayout({ tiles })).toThrow(message);
    refuses([tile({ x: 8, w: 6 })], /inside the 12 columns/);
    refuses([tile({ w: 0 })], /width/);
    refuses([tile({ h: 2.5 })], /height/);
    refuses([tile({ y: -1 })], /row/);
    refuses([tile({ type: 'clock' })], /type must be one of/);
    // Nor a name an object has anyway
    refuses([tile({ type: 'constructor' })], /type must be one of/);
    refuses([tile({ type: 'toString' })], /type must be one of/);
    refuses([tile(), tile()], /another tile has the id t1/);
    refuses([tile({ id: 'has space' })], /id must be/);
    refuses([tile({ config: { databasePageId: 'not-an-id' } })], /databasePageId/);
  });

  it('refuses what isn\'t a layout, and too many tiles', () => {
    expect(() => normalizeDashboardLayout(null)).toThrow(/tiles/);
    expect(() => normalizeDashboardLayout({ tiles: 'no' })).toThrow(/tiles/);
    expect(() => normalizeDashboardLayout({ tiles: Array.from({ length: 61 }, (_, i) => tile({ id: `t${i}` })) })).toThrow(/at most 60/);
  });

  it('points a copied dashboard\'s tiles at the copies of their databases, on their default view', () => {
    const COPY = '33333333-3333-4333-8333-333333333333';
    const OTHER = '44444444-4444-4444-8444-444444444444';
    const layout = normalizeDashboardLayout({ tiles: [tile(), tile({ id: 't2', config: { databasePageId: OTHER, viewId: VIEW } })] });
    const copied = remapDashboardDatabases(layout, new Map([[DB, COPY]]));
    expect(copied.tiles[0].config).toEqual({ databasePageId: COPY, viewId: null });
    expect(copied.tiles[1].config).toEqual({ databasePageId: OTHER, viewId: VIEW });
  });
});
