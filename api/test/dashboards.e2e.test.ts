import { beforeAll, describe, expect, it } from 'vitest';
import { USERS, Session, addMember, createPage, createWorkspace, loginAs } from './helpers';

// Dashboard pages: their layout is saved whole, checked, and only by those who can edit the page.

let alice: Session;
let workspaceId: string;

beforeAll(async () => {
  alice = await loginAs(USERS.alice.email);
  workspaceId = await createWorkspace(alice);
});

const tile = (databasePageId: string | null, over: Record<string, unknown> = {}) => ({
  id: 'projects',
  type: 'database',
  x: 0,
  y: 0,
  w: 8,
  h: 5,
  config: { databasePageId, viewId: null },
  ...over,
});

describe('dashboard pages', () => {
  it('starts with no tiles, and keeps a saved layout', async () => {
    const page = await createPage(alice, workspaceId, { kind: 'DASHBOARD' });
    expect(page.kind).toBe('DASHBOARD');
    expect(page.dashboard).toEqual({ tiles: [] });
    const database = await createPage(alice, workspaceId, { kind: 'DATABASE' });

    const saved = await alice.put(`/pages/${page.id}/dashboard`, { layout: { tiles: [tile(database.id)] } });
    expect(saved.status).toBe(200);
    const reread = await alice.get(`/pages/${page.id}`);
    expect(reread.body.dashboard).toEqual({ tiles: [tile(database.id)] });
  });

  it("refuses a layout that doesn't fit, and a layout on a page that isn't a dashboard", async () => {
    const page = await createPage(alice, workspaceId, { kind: 'DASHBOARD' });
    const offGrid = await alice.put(`/pages/${page.id}/dashboard`, { layout: { tiles: [tile(null, { x: 10, w: 4 })] } });
    expect(offGrid.status).toBe(400);
    expect(offGrid.body.message).toMatch(/inside the 12 columns/);
    expect((await alice.get(`/pages/${page.id}`)).body.dashboard).toEqual({ tiles: [] });

    const doc = await createPage(alice, workspaceId);
    expect((await alice.put(`/pages/${doc.id}/dashboard`, { layout: { tiles: [] } })).status).toBe(400);
  });

  it('is changed only by those who can edit the page', async () => {
    const page = await createPage(alice, workspaceId, { kind: 'DASHBOARD' });
    const shared = await createWorkspace(alice);
    const inShared = await createPage(alice, shared, { kind: 'DASHBOARD' });
    const bob = await loginAs(USERS.bob.email);
    await addMember(alice, shared, USERS.bob.email, 'VIEWER', bob);
    expect((await bob.put(`/pages/${inShared.id}/dashboard`, { layout: { tiles: [] } })).status).toBe(403);
    // Nor in a workspace he isn't in
    expect([403, 404]).toContain((await bob.put(`/pages/${page.id}/dashboard`, { layout: { tiles: [] } })).status);
  });

  it('a new page set up as a dashboard starts with no tiles', async () => {
    const page = await createPage(alice, workspaceId, { setupStatus: 'PENDING' });
    const setUp = await alice.patch(`/pages/${page.id}/setup`, { kind: 'DASHBOARD', setupStatus: 'COMPLETE' });
    expect(setUp.status).toBe(200);
    const reread = (await alice.get(`/pages/${page.id}`)).body;
    expect(reread.kind).toBe('DASHBOARD');
    expect(reread.dashboard).toEqual({ tiles: [] });
  });

  it('a copy keeps its tiles, pointed at the copies of databases copied with it', async () => {
    const page = await createPage(alice, workspaceId, { kind: 'DASHBOARD' });
    const inside = await createPage(alice, workspaceId, { kind: 'DATABASE', parentId: page.id });
    const elsewhere = await createPage(alice, workspaceId, { kind: 'DATABASE' });
    await alice.put(`/pages/${page.id}/dashboard`, { layout: { tiles: [tile(inside.id), tile(elsewhere.id, { id: 'other', y: 5 })] } });

    const copy = await alice.post(`/pages/${page.id}/duplicate`);
    expect(copy.status).toBe(201);
    const tiles = (await alice.get(`/pages/${copy.body.id}`)).body.dashboard.tiles;
    const children = (await alice.get(`/pages?workspaceId=${workspaceId}`)).body;
    const copiedInside = (Array.isArray(children) ? children : children.pages ?? []).find((p: any) => p.parentId === copy.body.id && p.kind === 'DATABASE');
    expect(copiedInside).toBeTruthy();
    expect(tiles.map((t: any) => t.config.databasePageId)).toEqual([copiedInside.id, elsewhere.id]);
  });
});
