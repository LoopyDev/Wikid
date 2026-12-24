import type { Page } from '@playwright/test';
import { test, expect, createPage, openPage, unique } from './fixtures';

const mainPane = (page: Page) => page.locator('.wikid-mainframe');
const sidePane = (page: Page) => page.locator('.split-pane');
const handleIn = (pane: ReturnType<typeof mainPane>) => pane.locator('.drag-handle--floating:not(.drag-handle--list)');

async function openInSplit(page: Page, title: string) {
  const item = page.getByRole('complementary').locator('.sidebar__item', { has: page.getByText(title, { exact: true }) });
  await item.hover();
  await item.locator('.page-menu-btn').click();
  await page.getByRole('button', { name: 'Open in split' }).click();
}

test.describe('split view', () => {
  test("each page's block handle follows the mouse in its own pane only", async ({ alice: page, workspaceId }) => {
    const left = await createPage(page, workspaceId);
    const rightTitle = unique('Right');
    await createPage(page, workspaceId, { title: rightTitle });
    await openPage(page, left);
    await mainPane(page).locator('.ProseMirror').click();
    await page.keyboard.type('Left one\nLeft two');
    await openInSplit(page, rightTitle);
    await sidePane(page).locator('.ProseMirror').click();
    await page.keyboard.type('Right one\nRight two');
    await expect(sidePane(page).locator('.ProseMirror')).toContainText('Right two');

    await mainPane(page).getByText('Left two').hover();
    await expect(handleIn(mainPane(page))).toBeVisible();
    // Over the page beside it: its handle, and the first page's goes (the first page's editor stops
    // working out what's under the mouse there: on every move, it laid out the whole window)
    await sidePane(page).getByText('Right one').hover();
    await expect(handleIn(sidePane(page))).toBeVisible();
    await expect(handleIn(mainPane(page))).toHaveCount(0);
    await sidePane(page).getByText('Right two').hover();
    await expect(handleIn(sidePane(page))).toBeVisible();
    await expect(handleIn(mainPane(page))).toHaveCount(0);
    // And back
    await mainPane(page).getByText('Left one').hover();
    await expect(handleIn(mainPane(page))).toBeVisible();
    await expect(handleIn(sidePane(page))).toHaveCount(0);
  });

  test("a database beside a page: moving over it, the page's editor reads no layout", async ({ alice: page, workspaceId }) => {
    const dbTitle = unique('Beside');
    const db = await createPage(page, workspaceId, { title: dbTitle, kind: 'DATABASE' });
    const titleField = (await (await page.request.get(`/api/pages/${db}/database`)).json()).fields[0].id;
    await Promise.all(Array.from({ length: 12 }, (_, i) => page.request.post(`/api/pages/${db}/database/rows`, { data: { data: { [titleField]: `Row ${i + 1}` } } })));
    await openPage(page, await createPage(page, workspaceId));
    await mainPane(page).locator('.ProseMirror').click();
    await page.keyboard.type('A line\nAnother line');
    await openInSplit(page, dbTitle);
    await expect(sidePane(page).locator('tbody tr')).toHaveCount(12);
    const box = (await sidePane(page).locator('tbody').boundingBox())!;
    const sweep = async () => {
      for (let i = 0; i < 30; i += 1) await page.mouse.move(box.x + 20 + (i % 10) * 12, box.y + 8 + Math.floor(i / 10) * 30);
    };
    // Into the database once (the page's handle goes), then count what reads the window's layout
    await sweep();
    await page.evaluate(() => {
      const w = window as any;
      w.__layoutReads = 0;
      const count = (owner: any, name: string) => {
        const original = owner[name];
        owner[name] = function (this: unknown, ...args: unknown[]) { w.__layoutReads += 1; return original.apply(this, args); };
      };
      count(Element.prototype, 'getBoundingClientRect');
      count(window, 'getComputedStyle');
      count(Document.prototype, 'elementFromPoint');
    });
    await sweep();
    // (The database's own hover reads none either: what's counted would be the page's)
    expect(await page.evaluate(() => (window as any).__layoutReads)).toBe(0);
  });
});
