import type { Page } from '@playwright/test';
import { test, expect, createPage, unique } from './fixtures';
import { main, openViewOptions } from './database-helpers';

// A board view: a card dragged to another column (or moved with its "Move to" list, by keyboard or
// on a phone) takes that column's choice.

/** A database with a Status select, rows in it, and a board grouped by Status; opened on the board. */
async function boardWith(page: Page, workspaceId: string, rows: Array<[string, string | null]>, { hide }: { hide?: string } = {}) {
  const id = await createPage(page, workspaceId, { kind: 'DATABASE', title: unique('Tasks') });
  const db = await (await page.request.get(`/api/pages/${id}/database`)).json();
  const name = db.fields.find((f: any) => f.name === 'Name').id;
  const status = (
    await (await page.request.post(`/api/pages/${id}/database/fields`, { data: { name: 'Status', type: 'SELECT', options: { choices: ['To do', 'Doing', 'Done'] } } })).json()
  ).id as string;
  for (const [title, value] of rows) {
    await page.request.post(`/api/pages/${id}/database/rows`, { data: { data: { [name]: title, ...(value ? { [status]: value } : {}) } } });
  }
  // A filter hiding the rows with this choice
  const filters = hide ? { match: 'AND', rules: [{ fieldId: status, operator: 'is_not', value: hide }] } : undefined;
  expect((await page.request.post(`/api/pages/${id}/database/views`, { data: { name: 'Board', type: 'BOARD', config: { groupFieldId: status, ...(filters ? { filters } : {}) } } })).status()).toBe(201);
  await page.goto(`/doc/${id}`);
  await main(page).getByRole('button', { name: 'Board' }).click();
  const statusOf = async (title: string) => {
    const { rows: all } = await (await page.request.get(`/api/pages/${id}/database`)).json();
    return all.find((row: any) => row.data[name] === title)?.data[status] ?? null;
  };
  return { id, statusOf };
}

const column = (page: Page, label: string) => main(page).locator('.db-board__column').filter({ has: page.locator('.db-board__column-title', { hasText: new RegExp(`^${label}$`) }) });
const card = (page: Page, title: string) =>
  main(page).locator('.db-board__card-wrap').filter({ has: page.locator('.db-board__card-title', { hasText: new RegExp(`^${title}$`) }) });

test.describe('board view', () => {
  // Wide enough for the whole board: a drag scrolls a board that runs off the side under the pointer
  test.use({ viewport: { width: 1600, height: 900 } });

  test('its settings are in a View options menu, as a gallery\'s are', async ({ alice: page, workspaceId }) => {
    const { id } = await boardWith(page, workspaceId, [['Write', 'To do']]);
    const groupBy = main(page).getByLabel('Group by');
    // Which fields its cards show is in there too, not a Columns button beside it
    await expect(main(page).getByRole('button', { name: 'Columns' })).toHaveCount(0);
    // Out of the way until asked for
    await expect(groupBy).toBeHidden();
    await expect(main(page).getByLabel('Colour cards by')).toBeHidden();
    await openViewOptions(page);
    await expect(groupBy).toBeVisible();
    await expect(main(page).getByLabel('Colour cards by')).toBeVisible();
    await expect(main(page).getByLabel('Colour style')).toBeVisible();
    // ...and they work from there. (Grouped by Status, the cards leave it out: their column says it)
    const statusOnCard = main(page).locator('.db-board__card-field', { hasText: 'To do' });
    await expect(statusOnCard).toHaveCount(0);
    await groupBy.selectOption('None');
    await expect(column(page, 'To do')).toHaveCount(0);
    await expect(statusOnCard).toHaveCount(1);
    await main(page).locator('.db-view-options .db-card-fields__option', { hasText: 'Status' }).locator('input').uncheck();
    await expect(statusOnCard).toHaveCount(0);
    const view = async () => (await (await page.request.get(`/api/pages/${id}/database`)).json()).views[0];
    await expect.poll(async () => (await view()).config.groupFieldId ?? null).toBe(null);
  });

  test('a long board scrolls as one, in the window: its column headers stay in sight, and its sideways scrollbar too', async ({ alice: page, workspaceId }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    const rows = (count: number, status: string) => Array.from({ length: count }, (_, i) => [`${status} ${i + 1}`, status] as [string, string]);
    // A long column, a short one, and one between (longer than the box, shorter than the longest)
    await boardWith(page, workspaceId, [...rows(40, 'To do'), ...rows(2, 'Doing'), ...rows(14, 'Done')]);
    const box = main(page).locator('.db-board__columns');
    await expect(column(page, 'To do').locator('.db-board__card-title')).toHaveCount(40);
    // No taller than the window, so its bottom (and the sideways scrollbar there) can be in sight
    const { height } = (await box.boundingBox())!;
    expect(height).toBeLessThanOrEqual(720);
    expect(await box.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);

    // Scrolled down inside it, the columns' headers stay at its top
    await box.evaluate((el) => (el.scrollTop = el.scrollHeight));
    const header = column(page, 'To do').locator('.db-board__column-header');
    await expect.poll(async () => Math.round((await header.boundingBox())!.y - (await box.boundingBox())!.y)).toBeLessThanOrEqual(1);
    // A short column's too (each column as tall as the longest)...
    const shortHeader = column(page, 'Doing').locator('.db-board__column-header');
    await expect.poll(async () => Math.round((await shortHeader.boundingBox())!.y - (await box.boundingBox())!.y)).toBeLessThanOrEqual(1);
    // ...and its cards stay under it, not scrolled away
    const below = async (title: string) => {
      const b = (await box.boundingBox())!;
      const c = (await card(page, title).boundingBox())!;
      return { top: c.y - b.y, bottom: b.y + b.height - (c.y + c.height) };
    };
    await expect.poll(async () => (await below('Doing 1')).top).toBeGreaterThan(0);
    expect((await below('Doing 1')).top).toBeLessThan(100);
    // Its column is drawn round its header and cards only, not on down the box (though it can take
    // a card dropped anywhere down it)
    const painted = column(page, 'Doing');
    expect(await painted.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgba(0, 0, 0, 0)');
    // (Its last card, then its "+ New")
    const belowLastCard = async () => {
      const cardsBox = (await painted.locator('.db-board__cards').boundingBox())!;
      const addNew = (await painted.getByRole('button', { name: 'New card in Doing' }).boundingBox())!;
      expect(addNew.y).toBeGreaterThan((await card(page, 'Doing 2').boundingBox())!.y);
      return cardsBox.y + cardsBox.height - (addNew.y + addNew.height);
    };
    await expect.poll(belowLastCard).toBeLessThanOrEqual(16);
    expect(await painted.locator('.db-board__cards').evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
    // A column longer than the box, though shorter than the longest: its last card, whole, at the
    // bottom (above its "+ New", whole too)
    const doneAdd = column(page, 'Done').getByRole('button', { name: 'New card in Done' });
    const belowAdd = async () => {
      const b = (await box.boundingBox())!;
      const a = (await doneAdd.boundingBox())!;
      return b.y + b.height - (a.y + a.height);
    };
    await expect.poll(async () => Math.round(await belowAdd())).toBeGreaterThanOrEqual(0);
    expect(await belowAdd()).toBeLessThan(40);
    expect((await below('Done 14')).bottom).toBeLessThan(90);
    await expect(card(page, 'Done 14')).toBeInViewport({ ratio: 1 });
    await expect(doneAdd).toBeInViewport({ ratio: 1 });
    // ...over the cards, not see-through
    expect(await header.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
  });

  test('a card dragged to another column takes its choice; to "No value", none', async ({ alice: page, workspaceId }) => {
    const { statusOf } = await boardWith(page, workspaceId, [['Write', 'To do'], ['Test', 'To do']]);
    await expect(column(page, 'To do').locator('.db-board__card-title')).toHaveText(['Write', 'Test']);

    await card(page, 'Write').locator('.db-board__card').dragTo(column(page, 'Done'));
    await expect(column(page, 'Done').locator('.db-board__card-title')).toHaveText(['Write']);
    await expect(column(page, 'To do').locator('.db-board__card-title')).toHaveText(['Test']);
    await expect.poll(() => statusOf('Write')).toBe('Done');

    await card(page, 'Write').locator('.db-board__card').dragTo(column(page, 'No value'));
    await expect(column(page, 'No value').locator('.db-board__card-title')).toHaveText(['Write']);
    await expect.poll(() => statusOf('Write')).toBe(null);
  });

  test('a card moves with its "Move to" list too, by keyboard', async ({ alice: page, workspaceId }) => {
    const { statusOf } = await boardWith(page, workspaceId, [['Write', 'To do']]);
    const moveTo = card(page, 'Write').getByRole('combobox', { name: 'Move “Write” to' });
    await moveTo.focus();
    await moveTo.selectOption('Doing');
    await expect(column(page, 'Doing').locator('.db-board__card-title')).toHaveText(['Write']);
    await expect.poll(() => statusOf('Write')).toBe('Doing');
    // The keyboard goes on from the card's list in its new column
    await expect(card(page, 'Write').getByRole('combobox')).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(card(page, 'Write').getByRole('button')).toBeFocused();
  });

  test("moved to a column the view's filter hides, it says so, and Undo puts it back", async ({ alice: page, workspaceId }) => {
    const { statusOf } = await boardWith(page, workspaceId, [['Write', 'To do']], { hide: 'Done' });
    await card(page, 'Write').locator('.db-board__card').dragTo(column(page, 'Done'));
    const notice = main(page).getByRole('status').filter({ hasText: '“Write” moved to Done' });
    await expect(notice).toContainText("this view doesn't show it");
    await expect.poll(() => statusOf('Write')).toBe('Done');
    await expect(card(page, 'Write')).toHaveCount(0);

    await notice.getByRole('button', { name: 'Undo' }).click();
    await expect(column(page, 'To do').locator('.db-board__card-title')).toHaveText(['Write']);
    await expect.poll(() => statusOf('Write')).toBe('To do');
    await expect(notice).toHaveCount(0);
  });

  test('several moved out of sight one after another: one notice, whose Undo puts them all back', async ({ alice: page, workspaceId }) => {
    const { statusOf } = await boardWith(page, workspaceId, [['Write', 'To do'], ['Test', 'Doing'], ['Plan', 'To do']], { hide: 'Done' });
    await card(page, 'Write').locator('.db-board__card').dragTo(column(page, 'Done'));
    await card(page, 'Test').locator('.db-board__card').dragTo(column(page, 'Done'));
    const notice = main(page).getByRole('status');
    await expect(notice).toContainText("“Write” and 1 more moved where this view doesn't show them");
    await expect.poll(() => statusOf('Test')).toBe('Done');

    await notice.getByRole('button', { name: 'Undo' }).click();
    await expect.poll(() => statusOf('Write')).toBe('To do');
    await expect.poll(() => statusOf('Test')).toBe('Doing');
    await expect(notice).toHaveCount(0);

    // A move that stays in sight ends the notice (it was about the board as it was)
    await card(page, 'Write').locator('.db-board__card').dragTo(column(page, 'Done'));
    await expect(notice).toContainText('“Write” moved to Done');
    await card(page, 'Plan').locator('.db-board__card').dragTo(column(page, 'Doing'));
    await expect(notice).toHaveCount(0);
  });

  test('"+ New" at the foot of a column adds a card there, with its value filled in', async ({ alice: page, workspaceId }) => {
    const { id, statusOf } = await boardWith(page, workspaceId, [['Write', 'To do']]);
    await column(page, 'Doing').getByRole('button', { name: 'New card in Doing' }).click();
    const name = column(page, 'Doing').getByRole('textbox', { name: 'New card’s name' });
    await expect(name).toBeFocused();
    await name.fill('Plan');
    await name.press('Enter');
    await expect(column(page, 'Doing').locator('.db-board__card-title')).toHaveText(['Plan']);
    await expect.poll(() => statusOf('Plan')).toBe('Doing');
    // Ready for the next one; nothing added without a name
    await expect(name).toBeFocused();
    await expect(name).toHaveValue('');
    await name.press('Enter');
    await name.fill('Review');
    await name.press('Enter');
    await expect(column(page, 'Doing').locator('.db-board__card-title')).toHaveText(['Plan', 'Review']);
    await expect.poll(() => statusOf('Review')).toBe('Doing');
    // Escape puts it away
    await name.press('Escape');
    await expect(name).toHaveCount(0);
    await expect(column(page, 'Doing').getByRole('button', { name: 'New card in Doing' })).toBeFocused();

    // In "No value": no value
    await column(page, 'No value').getByRole('button', { name: 'New card in No value' }).click();
    const noValueName = column(page, 'No value').getByRole('textbox', { name: 'New card’s name' });
    await noValueName.fill('Someday');
    await noValueName.press('Enter');
    await expect(column(page, 'No value').locator('.db-board__card-title')).toHaveText(['Someday']);
    await expect.poll(async () => (await statusOf('Someday')) === null && (await statusOf('Write')) === 'To do').toBe(true);
    const { rows } = await (await page.request.get(`/api/pages/${id}/database`)).json();
    expect(rows.some((row: any) => Object.values(row.data).includes('Someday'))).toBe(true);
  });

  test("added in a column the view's filter hides, it says so", async ({ alice: page, workspaceId }) => {
    const { statusOf } = await boardWith(page, workspaceId, [['Write', 'To do']], { hide: 'Done' });
    await column(page, 'Done').getByRole('button', { name: 'New card in Done' }).click();
    const name = column(page, 'Done').getByRole('textbox', { name: 'New card’s name' });
    await name.fill('Shipped');
    await name.press('Enter');
    const notice = main(page).getByRole('status').filter({ hasText: '“Shipped” added to Done' });
    await expect(notice).toContainText("this view doesn't show it");
    await expect(notice.getByRole('button', { name: 'Undo' })).toHaveCount(0);
    await expect.poll(() => statusOf('Shipped')).toBe('Done');
  });

  test('a name typed in one column\'s box comes along to another\'s', async ({ alice: page, workspaceId }) => {
    const { statusOf } = await boardWith(page, workspaceId, [['Write', 'To do']]);
    await column(page, 'To do').getByRole('button', { name: 'New card in To do' }).click();
    await column(page, 'To do').getByRole('textbox', { name: 'New card’s name' }).fill('Deploy');
    await column(page, 'Doing').getByRole('button', { name: 'New card in Doing' }).click();
    const name = column(page, 'Doing').getByRole('textbox', { name: 'New card’s name' });
    await expect(name).toHaveValue('Deploy');
    await name.press('Enter');
    await expect.poll(() => statusOf('Deploy')).toBe('Doing');
  });

  test("groups hidden from View options, or folded up from a column's header, stay so for the view", async ({ alice: page, workspaceId }) => {
    const { id, statusOf } = await boardWith(page, workspaceId, [['Write', 'To do'], ['Test', 'Doing'], ['Ship', 'Done']]);
    const titles = () => main(page).locator('.db-board__column-title').allInnerTexts();
    const config = async () => (await (await page.request.get(`/api/pages/${id}/database`)).json()).views[0].config;
    await expect.poll(titles).toEqual(['To do', 'Doing', 'Done', 'No value']);

    // Hidden: gone from the board, and from a card's "Move to" list
    await openViewOptions(page);
    await main(page).locator('.db-card-fields__option', { hasText: /^\s*No value\s*$/ }).locator('input').uncheck();
    await main(page).locator('.db-card-fields__option', { hasText: /^\s*Done\s*$/ }).locator('input').uncheck();
    await expect.poll(titles).toEqual(['To do', 'Doing']);
    await expect(card(page, 'Write').locator('.db-board__move option')).toHaveText(['To do', 'Doing']);
    await expect.poll(async () => (await config()).hiddenGroups?.sort()).toEqual(['Done', '__none__']);
    await main(page).locator('.db-card-fields__option', { hasText: /^\s*Done\s*$/ }).locator('input').check();
    await page.keyboard.press('Escape');
    await page.mouse.click(5, 5);
    await expect.poll(titles).toEqual(['To do', 'Doing', 'Done']);

    // Folded up: its cards hidden, its count still shown; a card can still be dropped on it
    await column(page, 'Doing').getByRole('button', { name: 'Collapse Doing' }).click();
    await expect(column(page, 'Doing')).toHaveClass(/db-board__column--collapsed/);
    await expect(card(page, 'Test')).toHaveCount(0);
    await expect(column(page, 'Doing').locator('.db-view-tab__count')).toHaveText('1');
    await expect.poll(async () => (await config()).collapsedGroups).toEqual(['Doing']);
    await card(page, 'Write').locator('.db-board__card').dragTo(column(page, 'Doing'));
    await expect.poll(() => statusOf('Write')).toBe('Doing');
    await expect(column(page, 'Doing').locator('.db-view-tab__count')).toHaveText('2');

    // Kept with the view
    await page.reload();
    await main(page).getByRole('button', { name: 'Board' }).click();
    await expect.poll(titles).toEqual(['To do', 'Doing', 'Done']);
    await expect(column(page, 'Doing')).toHaveClass(/db-board__column--collapsed/);
    await column(page, 'Doing').getByRole('button', { name: 'Expand Doing' }).click();
    await expect(column(page, 'Doing').locator('.db-board__card-title')).toHaveText(['Write', 'Test']);
    await expect.poll(async () => (await config()).collapsedGroups ?? []).toEqual([]);
  });

  test('grouped by another column, the hidden and folded-up groups start again', async ({ alice: page, workspaceId }) => {
    const { id } = await boardWith(page, workspaceId, [['Write', 'To do']]);
    const view = (await (await page.request.get(`/api/pages/${id}/database`)).json()).views[0];
    await page.request.patch(`/api/database-views/${view.id}`, { data: { configPatch: { hiddenGroups: ['Done'], collapsedGroups: ['Doing'] } } });
    const priority = (await (await page.request.post(`/api/pages/${id}/database/fields`, { data: { name: 'Priority', type: 'SELECT', options: { choices: ['High', 'Low'] } } })).json()).id;
    await page.reload();
    await main(page).getByRole('button', { name: 'Board' }).click();
    await openViewOptions(page);
    await main(page).getByLabel('Group by').selectOption(priority);
    const groups = async () => {
      const config = (await (await page.request.get(`/api/pages/${id}/database`)).json()).views[0].config;
      return [config.groupFieldId, config.hiddenGroups ?? [], config.collapsedGroups ?? []];
    };
    await expect.poll(groups).toEqual([priority, [], []]);
    // Through the API too (MCP, another app): the server lets them go
    await page.request.patch(`/api/database-views/${view.id}`, { data: { configPatch: { hiddenGroups: ['High'], collapsedGroups: ['Low'] } } });
    const status = view.config.groupFieldId;
    await page.request.patch(`/api/database-views/${view.id}`, { data: { configPatch: { groupFieldId: status } } });
    expect(await groups()).toEqual([status, [], []]);
  });

  test('a hidden or folded-up group follows its choice renamed', async ({ alice: page, workspaceId }) => {
    const { id } = await boardWith(page, workspaceId, [['Write', 'To do'], ['Ship', 'Done']]);
    const view = (await (await page.request.get(`/api/pages/${id}/database`)).json()).views[0];
    await page.request.patch(`/api/database-views/${view.id}`, { data: { configPatch: { hiddenGroups: ['Done'], collapsedGroups: ['To do'] } } });
    await page.reload();
    await main(page).getByRole('button', { name: 'Table', exact: true }).click();
    await main(page).locator('thead th', { hasText: 'Status' }).locator('button').first().click();
    await page.getByRole('button', { name: /^Opt\s*Options/ }).click();
    await page.locator('.db-option-row').nth(2).locator('.db-option-input').fill('Complete');
    await page.mouse.click(5, 300);
    await expect.poll(async () => {
      const config = (await (await page.request.get(`/api/pages/${id}/database`)).json()).views[0].config;
      return [config.hiddenGroups, config.collapsedGroups];
    }).toEqual([['Complete'], ['To do']]);
    await main(page).getByRole('button', { name: 'Board', exact: true }).click();
    await expect.poll(() => main(page).locator('.db-board__column-title').allInnerTexts()).toEqual(['To do', 'Doing', 'No value']);
  });
});
