import { test, expect, createPage, openPage, editor, blockTexts, placeCursor, signIn, USERS } from './fixtures';
import type { Page } from '@playwright/test';

// A tablet upright and a phone: the sidebar is a drawer over the page, and nothing runs off the side.

const sidebar = (page: Page) => page.locator('aside.sidebar');
const menuButton = (page: Page) => page.getByRole('main').getByRole('button', { name: 'Show sidebar' });
// The sidebar is on the screen
const sidebarShowing = (page: Page) =>
  sidebar(page).evaluate((el) => {
    const r = el.getBoundingClientRect();
    return r.right > 1 && getComputedStyle(el).opacity !== '0';
  });
const fitsWidth = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

test.describe('narrow screens', () => {
  test('a tablet: the sidebar is a drawer, opened from the top bar, closed by picking a page, a tap beside it or Escape', async ({ alice: page, workspaceId }) => {
    const first = await createPage(page, workspaceId, { title: 'First page' });
    await createPage(page, workspaceId, { title: 'Second page' });
    await page.setViewportSize({ width: 820, height: 1180 });
    await openPage(page, first);
    // The page has the width, with nothing over it
    await expect.poll(() => sidebarShowing(page)).toBe(false);
    expect(await fitsWidth(page)).toBe(true);
    const box = (await editor(page).boundingBox())!;
    expect(box.x).toBeLessThan(80);

    // Open it, and pick a page: that page opens, and the drawer closes
    await menuButton(page).click();
    await expect.poll(() => sidebarShowing(page)).toBe(true);
    await sidebar(page).getByText('Second page', { exact: true }).click();
    await expect(page.getByRole('main').getByRole('textbox', { name: 'Untitled page' })).toHaveValue('Second page');
    await expect.poll(() => sidebarShowing(page)).toBe(false);

    // Picking the page already open closes it too
    await menuButton(page).click();
    await expect.poll(() => sidebarShowing(page)).toBe(true);
    await sidebar(page).getByText('Second page', { exact: true }).click();
    await expect.poll(() => sidebarShowing(page)).toBe(false);

    // A tap beside it closes it; so does Escape; and hovering the menu button doesn't open it
    await menuButton(page).click();
    await expect.poll(() => sidebarShowing(page)).toBe(true);
    await page.locator('.sidebar-drawer-backdrop').click({ position: { x: 700, y: 600 } });
    await expect.poll(() => sidebarShowing(page)).toBe(false);
    await menuButton(page).click();
    await expect.poll(() => sidebarShowing(page)).toBe(true);
    await page.keyboard.press('Escape');
    await expect.poll(() => sidebarShowing(page)).toBe(false);
    await menuButton(page).hover();
    await page.waitForTimeout(400);
    expect(await sidebarShowing(page)).toBe(false);

    // Its own close button
    await menuButton(page).click();
    await sidebar(page).getByRole('button', { name: 'Close sidebar' }).click();
    await expect.poll(() => sidebarShowing(page)).toBe(false);

    // Wide again: the sidebar is back beside the page, as it was (the drawer didn't change that)
    await page.setViewportSize({ width: 1400, height: 900 });
    await expect.poll(() => sidebarShowing(page)).toBe(true);
    await expect(page.locator('.sidebar-drawer-backdrop')).toHaveCount(0);
  });

  test('a phone: the page fits and takes typing, the top bar names the page, and settings fit', async ({ alice: page, workspaceId }) => {
    const id = await createPage(page, workspaceId, { title: 'Notes with a long title for a phone screen' });
    const p = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
    expect((await page.request.put(`/api/pages/${id}/content`, { data: { content: { type: 'doc', content: [p('A line of text long enough to wrap on a phone, and then some more.')] } } })).status()).toBe(200);
    await page.setViewportSize({ width: 390, height: 844 });
    await openPage(page, id);
    await expect(editor(page)).toContainText('A line of text');
    expect(await fitsWidth(page)).toBe(true);
    await expect.poll(() => sidebarShowing(page)).toBe(false);
    // The text uses the width (it had about a hundred pixels of gutter each side)
    const line = (await editor(page).locator('p').first().boundingBox())!;
    expect(line.width).toBeGreaterThan(320);
    // The top bar names the page you're on
    await expect(page.getByRole('main').locator('.crumbs > :last-child')).toHaveText('Notes with a long title for a phone screen');
    await expect(page.getByRole('main').locator('.crumbs > :last-child')).toBeVisible();

    // At the end of the paragraph (End alone goes to the end of the wrapped line clicked on)
    await placeCursor(page, 0, 'end');
    await page.keyboard.type(' Typed.', { delay: 20 });
    await expect.poll(() => blockTexts(page)).toEqual(['A line of text long enough to wrap on a phone, and then some more. Typed.']);

    // Settings: its sections along the top, the section itself the width of the screen
    await menuButton(page).click();
    await sidebar(page).locator('.user-switch').click();
    await page.getByText('Settings', { exact: true }).click();
    await expect(page.locator('.settings-popup-card')).toBeVisible();
    await expect.poll(() => sidebarShowing(page)).toBe(false);
    const content = (await page.locator('.settings-popup-content').boundingBox())!;
    expect(content.width).toBeGreaterThan(330);
    expect(await fitsWidth(page)).toBe(true);
  });

  test("an admin view, which has no top bar, has its own button for the drawer", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 820, height: 1180 } });
    await signIn(context, USERS.admin.email);
    const page = await context.newPage();
    await page.goto('/');
    const open = page.locator('.narrow-menu-btn, .topbar-sidebar-toggle').first();
    await open.click();
    await expect.poll(() => sidebarShowing(page)).toBe(true);
    await sidebar(page).getByText('Users', { exact: true }).click();
    // The admin view, the drawer gone, and a way back to it
    await expect.poll(() => sidebarShowing(page)).toBe(false);
    await page.locator('.narrow-menu-btn').click();
    await expect.poll(() => sidebarShowing(page)).toBe(true);
    await context.close();
  });

  test("the sidebar doesn't scroll sideways, on a laptop or in a phone's drawer", async ({ alice: page, workspaceId }) => {
    const id = await createPage(page, workspaceId, { title: 'A page' });
    await createPage(page, workspaceId, { title: 'A subpage with a long enough title to need cutting short', parentId: id });
    const sideways = () => sidebar(page).evaluate((el) => el.scrollWidth - el.clientWidth);
    await page.setViewportSize({ width: 1400, height: 900 });
    await openPage(page, id);
    await expect.poll(() => sidebarShowing(page)).toBe(true);
    expect(await sideways()).toBe(0);
    await page.setViewportSize({ width: 390, height: 844 });
    await menuButton(page).click();
    await expect.poll(() => sidebarShowing(page)).toBe(true);
    expect(await sideways()).toBe(0);
  });

  test('columns sit side by side on a laptop and one under the other on a phone, keeping their widths for when there is room', async ({ alice: page, workspaceId }) => {
    await page.setViewportSize({ width: 1400, height: 900 });
    await openPage(page, await createPage(page, workspaceId));
    await page.evaluate(() => {
      const p = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
      (document.querySelector('.ProseMirror') as any).editor.commands.setContent({ type: 'doc', content: [
        { type: 'columns', content: [
          // Widths as a drag leaves them, a little over 100% in all
          { type: 'column', attrs: { width: 30.1 }, content: [p('Left')] },
          { type: 'column', attrs: { width: 40 }, content: [p('Middle'), { type: 'columns', content: [
            { type: 'column', content: [p('Inner one')] },
            { type: 'column', content: [p('Inner two')] },
          ] }] },
          { type: 'column', attrs: { width: 30 }, content: [p('Right')] },
        ] },
      ] });
    });
    const columns = editor(page).locator(':scope > [data-type="columns"] > [data-type="column"]');
    const inner = editor(page).locator('[data-type="column"] [data-type="column"]');
    const innerSideBySide = () => inner.evaluateAll((els) => els[0].getBoundingClientRect().y === els[1].getBoundingClientRect().y);
    const boxes = () => columns.evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width) }; }));
    const resizers = editor(page).locator('.tiptap-column__resizer');

    // Side by side: one row, the middle the widest, and the columns inside it side by side too
    await expect.poll(async () => new Set((await boxes()).map((b) => b.y)).size).toBe(1);
    let [left, middle] = await boxes();
    expect(middle.w).toBeGreaterThan(left.w);
    expect(await innerSideBySide()).toBe(true);
    await expect(resizers.first()).toBeVisible();

    // A phone: one under the other, in order, each the editor's width; no resizing, and nothing off the side
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(async () => { const b = await boxes(); return b[0].y < b[1].y && b[1].y < b[2].y; }).toBe(true);
    // (Waited for: the page settles to the narrower window a moment after the columns stack)
    const columnsBlock = editor(page).locator(':scope > [data-type="columns"]');
    await expect
      .poll(async () => {
        const block = await columnsBlock.boundingBox();
        if (!block) return false;
        const width = Math.round(block.width);
        const columnBoxes = await boxes();
        return columnBoxes.length === 3 && columnBoxes.every((box) => Math.abs(box.w - width) <= 1);
      })
      .toBe(true);
    await expect(resizers.first()).toBeHidden();
    expect(await innerSideBySide()).toBe(false);
    expect(await fitsWidth(page)).toBe(true);

    // Wide again: back side by side, the widths as they were
    await page.setViewportSize({ width: 1400, height: 900 });
    await expect.poll(async () => new Set((await boxes()).map((b) => b.y)).size).toBe(1);
    [left, middle] = await boxes();
    expect(middle.w).toBeGreaterThan(left.w);
  });
});

