import type { Page } from '@playwright/test';
import { test, expect, createPage, unique, addMember, USERS, waitForAllSaved } from './fixtures';

const main = (page: Page) => page.getByRole('main');
const tiles = (page: Page) => main(page).locator('.dashboard__tile');
const layoutOf = async (page: Page, id: string) => (await (await page.request.get(`/api/pages/${id}`)).json()).dashboard.tiles as any[];
const place = (tile: any) => [tile.x, tile.y, tile.w, tile.h];
// The row names a tile's table shows (in boxes to type in, or as text for someone who can only view)
const rowNames = (page: Page) =>
  tiles(page).locator('tbody tr').evaluateAll((rows) =>
    rows
      .map((row) => {
        const input = row.querySelector('.db-cell-input') as HTMLInputElement | null;
        return (input ? input.value : row.querySelector('td')?.textContent || '').trim();
      })
      .filter(Boolean),
  );

// A database with a few rows, to show on a dashboard
async function databaseWithRows(page: Page, workspaceId: string, title: string, names: string[]) {
  const id = await createPage(page, workspaceId, { kind: 'DATABASE', title });
  const nameField = (await (await page.request.get(`/api/pages/${id}/database`)).json()).fields[0].id;
  for (const name of names) await page.request.post(`/api/pages/${id}/database/rows`, { data: { data: { [nameField]: name } } });
  return id;
}

test.describe('dashboards', () => {
  test('made from the page types, a tile shows a database, and stays after a reload', async ({ alice: page, workspaceId }) => {
    const projects = unique('Projects');
    await databaseWithRows(page, workspaceId, projects, ['PortRef', 'Wikid']);
    // The workspace the test made, then a new page in it
    await page.goto(`/doc/${await createPage(page, workspaceId)}`);
    await page.getByRole('complementary').getByRole('button', { name: 'Public +' }).getByRole('button', { name: '+' }).click();
    await main(page).getByRole('textbox', { name: 'Untitled page' }).fill('Overview');
    await main(page).getByRole('button', { name: /^Dashboard/ }).click();
    await expect(main(page).getByText('No tiles yet.')).toBeVisible();
    const id = page.url().split('/doc/')[1].split(/[?#]/)[0];

    await main(page).getByRole('button', { name: 'Edit layout' }).click();
    await main(page).getByRole('button', { name: '+ Add tile' }).click();
    await expect(tiles(page)).toHaveCount(1);
    await tiles(page).getByRole('combobox').first().selectOption({ label: projects });
    await main(page).getByRole('button', { name: 'Done' }).click();
    await expect.poll(() => rowNames(page)).toEqual(['PortRef', 'Wikid']);

    await waitForAllSaved(page);
    await page.reload();
    await expect.poll(() => rowNames(page)).toEqual(['PortRef', 'Wikid']);
    expect((await layoutOf(page, id)).map((tile) => tile.type)).toEqual(['database']);
    // The title went to the page as a dashboard's does (not through a live document)
    expect((await (await page.request.get(`/api/pages/${id}`)).json()).title).toBe('Overview');
  });

  test('tiles move and resize with the keyboard, and by dragging, making room for each other', async ({ alice: page, workspaceId }) => {
    const id = await createPage(page, workspaceId, { kind: 'DASHBOARD', title: unique('Board') });
    const tile = (tileId: string, y: number) => ({ id: tileId, type: 'database', x: 0, y, w: 6, h: 3, config: {} });
    await page.request.put(`/api/pages/${id}/dashboard`, { data: { layout: { tiles: [tile('first', 0), tile('second', 3)] } } });
    await page.goto(`/doc/${id}`);
    await expect(tiles(page)).toHaveCount(2);
    await main(page).getByRole('button', { name: 'Edit layout' }).click();

    // Keyboard: wider (Shift+→), then the second moved up (↑), above the first
    const first = main(page).locator('[data-tile-id="first"]');
    const second = main(page).locator('[data-tile-id="second"]');
    await first.focus();
    await page.keyboard.press('Shift+ArrowRight');
    await expect(first.locator('.dashboard__tile-size')).toHaveText('7 × 3');
    await second.focus();
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    await waitForAllSaved(page);
    await expect.poll(async () => Object.fromEntries((await layoutOf(page, id)).map((t) => [t.id, place(t)]))).toEqual({
      second: [0, 0, 6, 3],
      first: [0, 3, 7, 3],
    });

    // Dragging: the first's bar up onto the second changes them back; its corner makes it taller
    const bar = first.locator('.dashboard__tile-bar');
    const from = (await bar.boundingBox())!;
    const to = (await second.boundingBox())!;
    await page.mouse.move(from.x + 40, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + 40, to.y + 10, { steps: 8 });
    await page.mouse.up();
    const corner = (await first.locator('.dashboard__tile-resize').boundingBox())!;
    await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2);
    await page.mouse.down();
    await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2 + 72 * 2, { steps: 8 });
    await page.mouse.up();
    await waitForAllSaved(page);
    await expect.poll(async () => Object.fromEntries((await layoutOf(page, id)).map((t) => [t.id, place(t)]))).toEqual({
      first: [0, 0, 7, 5],
      second: [0, 5, 6, 3],
    });
  });

  test('someone who can only view sees the tiles, but no Edit layout', async ({ alice, bob, workspaceId }) => {
    const shared = (await (await alice.request.post('/api/workspaces', { data: { name: unique('Shared') } })).json()).workspace.id;
    await addMember(alice, shared, USERS.bob.email, 'VIEWER');
    const projects = unique('Projects');
    const db = await databaseWithRows(alice, shared, projects, ['PortRef']);
    const id = await createPage(alice, shared, { kind: 'DASHBOARD', title: unique('Shared board') });
    await alice.request.put(`/api/pages/${id}/dashboard`, { data: { layout: { tiles: [{ id: 'p', type: 'database', x: 0, y: 0, w: 12, h: 5, config: { databasePageId: db } }] } } });
    await bob.goto(`/doc/${id}`);
    await expect.poll(() => rowNames(bob)).toEqual(['PortRef']);
    await expect(main(bob).getByRole('button', { name: 'Edit layout' })).toHaveCount(0);
    await alice.request.delete(`/api/workspaces/${shared}`);
    void workspaceId;
  });

  test("someone else's change to the layout reaches a dashboard open elsewhere, without a reload", async ({ alice, bob, workspaceId }) => {
    const id = await createPage(alice, workspaceId, { kind: 'DASHBOARD', title: unique('Live board') });
    const one = { id: 'one', type: 'database', x: 0, y: 0, w: 6, h: 3, config: {} };
    await alice.request.put(`/api/pages/${id}/dashboard`, { data: { layout: { tiles: [one] } } });
    await bob.goto(`/doc/${id}`);
    await expect(tiles(bob)).toHaveCount(1);
    await alice.request.put(`/api/pages/${id}/dashboard`, { data: { layout: { tiles: [one, { ...one, id: 'two', x: 6 }] } } });
    await expect(tiles(bob)).toHaveCount(2);
  });

  test('on a phone, the tiles are one under another, top to bottom', async ({ alice: page, workspaceId }) => {
    const id = await createPage(page, workspaceId, { kind: 'DASHBOARD', title: unique('Phone board') });
    const layout = { tiles: [
      { id: 'right', type: 'database', x: 6, y: 0, w: 6, h: 3, config: {} },
      { id: 'left', type: 'database', x: 0, y: 0, w: 6, h: 3, config: {} },
      { id: 'below', type: 'database', x: 0, y: 3, w: 12, h: 3, config: {} },
    ] };
    await page.request.put(`/api/pages/${id}/dashboard`, { data: { layout } });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/doc/${id}`);
    await expect(tiles(page)).toHaveCount(3);
    const boxes = await Promise.all(['left', 'right', 'below'].map(async (tileId) => (await main(page).locator(`[data-tile-id="${tileId}"]`).boundingBox())!));
    // One column: the same left edge, each below the last
    expect(new Set(boxes.map((box) => Math.round(box.x))).size).toBe(1);
    expect(boxes[0].y).toBeLessThan(boxes[1].y);
    expect(boxes[1].y).toBeLessThan(boxes[2].y);
  });
});
