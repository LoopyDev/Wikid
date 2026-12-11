import type { Page } from '@playwright/test';
import { test, expect, createPage, openPage, editor, blockTexts, placeCursor } from './fixtures';

// Find and replace in a page: Ctrl/⌘+F opens a find bar over the page, every match marked.

const bar = (page: Page) => page.locator('.find-bar');
const findBox = (page: Page) => bar(page).getByRole('textbox', { name: 'Find in page' });
const count = (page: Page) => bar(page).locator('.find-bar__count');

const fill = async (page: Page, blocks: string[]) => {
  await page.evaluate((texts) => {
    const p = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
    (document.querySelector('.ProseMirror') as any).editor.commands.setContent({ type: 'doc', content: texts.map(p) });
  }, blocks);
};

test.describe('find and replace', () => {
  test('⌘F finds in the page, Enter goes from match to match, Escape closes and leaves the cursor there', async ({ alice: page, workspaceId }) => {
    await openPage(page, await createPage(page, workspaceId));
    await fill(page, ['The cat sat.', 'A dog and a Cat.', 'No match here.', 'Last cat']);
    await placeCursor(page, 0, 'start');
    await page.keyboard.press('ControlOrMeta+f');
    await expect(findBox(page)).toBeFocused();
    await page.keyboard.type('cat');
    await expect(count(page)).toHaveText('1 of 3');
    // At the top right of the page's pane, just under the top bar (not down by the text)
    const barBox = (await bar(page).boundingBox())!;
    const topBar = (await page.locator('.topbar').first().boundingBox())!;
    expect(barBox.y).toBeGreaterThanOrEqual(topBar.y + topBar.height);
    expect(barBox.y).toBeLessThan(topBar.y + topBar.height + 24);
    // (Its right edge inside the pane's scrollbar, by a gap)
    const paneInnerRight = await page.locator('.wikid-mainframe').evaluate((el) => el.getBoundingClientRect().left + el.clientLeft + el.clientWidth);
    expect(paneInnerRight - (barBox.x + barBox.width)).toBeGreaterThanOrEqual(8);
    expect(paneInnerRight - (barBox.x + barBox.width)).toBeLessThan(40);
    await expect(editor(page).locator('.find-match')).toHaveCount(3);
    await expect(editor(page).locator('.find-match--current')).toHaveText('cat');

    await page.keyboard.press('Enter');
    await expect(count(page)).toHaveText('2 of 3');
    await expect(editor(page).locator('.find-match--current')).toHaveText('Cat');
    await page.keyboard.press('Shift+Enter');
    await expect(count(page)).toHaveText('1 of 3');

    // Match case
    await bar(page).getByRole('button', { name: 'Match case' }).click();
    await expect(count(page)).toHaveText('1 of 2');
    await bar(page).getByRole('button', { name: 'Match case' }).click();
    await findBox(page).fill('zebra');
    await expect(count(page)).toHaveText('No matches');
    await findBox(page).fill('dog');
    await expect(count(page)).toHaveText('1 of 1');

    // Escape: closed, nothing marked, the match chosen in the page (typing replaces it)
    await page.keyboard.press('Escape');
    await expect(bar(page)).toHaveCount(0);
    await expect(editor(page).locator('.find-match')).toHaveCount(0);
    await expect(editor(page)).toBeFocused();
    await page.keyboard.type('fox');
    await expect.poll(() => blockTexts(page)).toEqual(['The cat sat.', 'A fox and a Cat.', 'No match here.', 'Last cat']);
  });

  test('words chosen in the page are looked for; replace one, then all as one undo', async ({ alice: page, workspaceId }) => {
    await openPage(page, await createPage(page, workspaceId));
    await fill(page, ['red apple, red pear', 'red plum']);
    // (Edits closer together than this are one undo step)
    await page.waitForTimeout(700);
    // Choose the first "red"
    await placeCursor(page, 0, 'start');
    await page.evaluate(() => (document.querySelector('.ProseMirror') as any).editor.chain().focus().setTextSelection({ from: 1, to: 4 }).run());
    await page.keyboard.press('ControlOrMeta+f');
    await expect(findBox(page)).toHaveValue('red');
    await expect(count(page)).toHaveText('1 of 3');

    await bar(page).getByRole('button', { name: 'Show replace' }).click();
    const replaceBox = bar(page).getByRole('textbox', { name: 'Replace with' });
    await replaceBox.fill('green');
    await bar(page).getByRole('button', { name: 'Replace', exact: true }).click();
    await expect.poll(() => blockTexts(page)).toEqual(['green apple, red pear', 'red plum']);
    await expect(count(page)).toHaveText('1 of 2');
    await page.waitForTimeout(700);

    await bar(page).getByRole('button', { name: 'Replace all' }).click();
    await expect.poll(() => blockTexts(page)).toEqual(['green apple, green pear', 'green plum']);
    await expect(count(page)).toHaveText('No matches');
    await expect(bar(page)).toContainText('Replaced 2');

    // One undo takes back the whole "Replace all"
    await bar(page).getByRole('button', { name: 'Close find' }).click();
    await editor(page).click();
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => blockTexts(page)).toEqual(['green apple, red pear', 'red plum']);
  });

  test('⌘F from the page title opens it too; ⌘F again goes back to the Find box', async ({ alice: page, workspaceId }) => {
    await openPage(page, await createPage(page, workspaceId));
    await fill(page, ['alpha beta', 'beta']);
    await page.getByRole('main').getByRole('textbox', { name: 'Untitled page' }).focus();
    await page.keyboard.press('ControlOrMeta+f');
    await expect(findBox(page)).toBeFocused();
    await page.keyboard.type('beta');
    await expect(count(page)).toHaveText('1 of 2');
    await bar(page).getByRole('button', { name: 'Next match' }).click();
    await page.keyboard.press('ControlOrMeta+f');
    await expect(findBox(page)).toBeFocused();
    await expect(count(page)).toHaveText('2 of 2');
  });

  test("on a phone, with no ⌘F: the page's menu has Find in page", async ({ alice: page, workspaceId }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openPage(page, await createPage(page, workspaceId));
    await fill(page, ['one fish, two fish']);
    await page.getByRole('button', { name: 'Page actions' }).click();
    await page.getByRole('button', { name: 'Find in page' }).click();
    await expect(findBox(page)).toBeFocused();
    await page.keyboard.type('fish');
    await expect(count(page)).toHaveText('1 of 2');
    // It fits the screen
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const box = (await bar(page).boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
  });
});
