import type { Page } from '@playwright/test';
import { test, expect, createPage, unique } from './fixtures';
import { main, addNamedRow, rowNames } from './database-helpers';

// How a database shows its rows: a removed choice, a row page's icon and title, a short name,
// cards' values, and its view tabs' icons and names.

const fieldsOf = async (page: Page, id: string) => (await (await page.request.get(`/api/pages/${id}/database`)).json()).fields as any[];
const rowsOf = async (page: Page, id: string) => (await (await page.request.get(`/api/pages/${id}/database`)).json()).rows as any[];
const addField = async (page: Page, id: string, data: Record<string, unknown>) => (await (await page.request.post(`/api/pages/${id}/database/fields`, { data })).json()).id as string;
const addRow = async (page: Page, id: string, data: Record<string, unknown>) => page.request.post(`/api/pages/${id}/database/rows`, { data: { data } });

test.describe('database display', () => {
  test('a select whose choice was removed shows the kept value alone, not over "Select…"', async ({ alice: page, workspaceId }) => {
    const id = await createPage(page, workspaceId, { kind: 'DATABASE', title: unique('Tasks') });
    const name = (await fieldsOf(page, id)).find((f) => f.name === 'Name').id;
    const status = await addField(page, id, { name: 'Status', type: 'SELECT', options: { choices: [{ value: 'To do' }, { value: 'Done' }] } });
    await addRow(page, id, { [name]: 'Ship', [status]: 'Done' });
    expect((await page.request.post(`/api/database-fields/${status}/change`, { data: { options: { choices: [{ value: 'To do' }] } } })).status()).toBe(201);
    await page.goto(`/doc/${id}`);
    const cell = main(page).locator('tbody tr').first().locator('.db-cell--kept');
    await expect(cell.locator('.db-cell-kept__text')).toHaveText('Done');
    // The select's own "Select…" is hidden under it, until it's opened to choose
    const select = cell.locator('select');
    await expect.poll(() => select.evaluate((el) => getComputedStyle(el).color)).toBe('rgba(0, 0, 0, 0)');
    await select.focus();
    await expect.poll(() => select.evaluate((el) => getComputedStyle(el).color)).not.toBe('rgba(0, 0, 0, 0)');
  });

  test("a row page's icon shows in its Name; a short name can be clicked into and typed on", async ({ alice: page, workspaceId }) => {
    const id = await createPage(page, workspaceId, { kind: 'DATABASE', title: unique('Tasks') });
    await page.goto(`/doc/${id}`);
    await addNamedRow(page, id, 'A');
    await expect.poll(async () => (await rowsOf(page, id))[0]?.pageId ?? null).not.toBeNull();
    const pageId = (await rowsOf(page, id))[0].pageId;
    const cell = main(page).locator('tbody tr').first();

    expect((await page.request.patch(`/api/pages/${pageId}`, { data: { icon: '🚀' } })).status()).toBe(200);
    await expect(cell.locator('.db-page-input__icon')).toHaveText('🚀');

    // A short name: a click on it puts the cursor in it (it landed on the Open button)
    const input = rowNames(page).first();
    const box = (await input.boundingBox())!;
    const text = await input.evaluate((el) => parseFloat(getComputedStyle(el).paddingLeft));
    await page.mouse.move(box.x + text + 4, box.y + box.height / 2);
    await page.mouse.click(box.x + text + 4, box.y + box.height / 2);
    await expect(input).toBeFocused();

    // Typed on, the cursor stays (a pause in the typing doesn't take it away), and the page's title
    // is saved as the cell's left
    await page.keyboard.press('End');
    await page.keyboard.type('lph', { delay: 40 });
    await page.waitForTimeout(600);
    await page.keyboard.type('a', { delay: 40 });
    await expect(input).toBeFocused();
    await expect(input).toHaveValue('Alpha');
    await input.blur();
    await expect.poll(async () => (await (await page.request.get(`/api/pages/${pageId}`)).json()).title).toBe('Alpha');
  });

  test("cards show a ticked box as ✓ and a date as shown, leave out empty fields and (on a board) the column it's grouped by", async ({ alice: page, workspaceId }) => {
    const id = await createPage(page, workspaceId, { kind: 'DATABASE', title: unique('Tasks') });
    const name = (await fieldsOf(page, id)).find((f) => f.name === 'Name').id;
    const status = await addField(page, id, { name: 'Status', type: 'SELECT', options: { choices: [{ value: 'To do' }] } });
    const paid = await addField(page, id, { name: 'Paid', type: 'CHECKBOX' });
    const due = await addField(page, id, { name: 'Due', type: 'DATE' });
    await addField(page, id, { name: 'Notes', type: 'TEXT' });
    await addRow(page, id, { [name]: 'Ticked', [status]: 'To do', [paid]: true, [due]: '2026-12-25' });
    await addRow(page, id, { [name]: 'Bare', [status]: 'To do', [paid]: false });
    await page.request.post(`/api/pages/${id}/database/views`, { data: { name: 'Board', type: 'BOARD', config: { groupFieldId: status } } });
    await page.request.post(`/api/pages/${id}/database/views`, { data: { name: 'Cards', type: 'GALLERY', config: {} } });
    await page.goto(`/doc/${id}`);
    const shownDate = await page.evaluate(() => new Date(2026, 11, 25).toLocaleDateString(undefined, { dateStyle: 'medium' }));
    const fieldsOn = (card: string, title: string) =>
      main(page)
        .locator(card)
        .filter({ hasText: title })
        .locator('.db-board__card-field, .db-gallery__field')
        .evaluateAll((els) => els.map((el) => (el as HTMLElement).innerText.replace(/\s+/g, ' ').trim()));

    await main(page).getByRole('button', { name: 'Board', exact: true }).click();
    await expect.poll(() => fieldsOn('.db-board__card', 'Ticked')).toEqual(['Paid ✓', `Due ${shownDate}`]);
    await expect.poll(() => fieldsOn('.db-board__card', 'Bare')).toEqual([]);

    await main(page).getByRole('button', { name: 'Cards', exact: true }).click();
    await expect.poll(() => fieldsOn('.db-gallery__card', 'Ticked')).toEqual(['Status To do', 'Paid ✓', `Due ${shownDate}`]);
    await expect.poll(() => fieldsOn('.db-gallery__card', 'Bare')).toEqual(['Status To do']);
  });

  test("a view's tab shows its type's icon, and a new view is named for its type, then numbered", async ({ alice: page, workspaceId }) => {
    const id = await createPage(page, workspaceId, { kind: 'DATABASE', title: unique('Tasks') });
    await addField(page, id, { name: 'Status', type: 'SELECT', options: { choices: [{ value: 'To do' }] } });
    await page.goto(`/doc/${id}`);
    await expect(main(page).getByRole('button', { name: 'Add row' })).toBeVisible();
    const add = async (hint: string) => {
      await main(page).getByRole('button', { name: 'Create form view' }).click();
      await page.locator('.block-menu__item', { hasText: hint }).click();
    };
    await add('Filter & sort rows');
    await add('Cards');
    await add('One row per line');
    await add('Cards');
    const names = async () => ((await (await page.request.get(`/api/pages/${id}/database`)).json()).views as any[]).map((v) => [v.name, v.icon]);
    await expect.poll(names).toEqual([
      ['Table 2', 'icon:table'],
      ['Gallery', 'icon:grid-3x3-gap'],
      ['List', 'icon:list-ul'],
      ['Gallery 2', 'icon:grid-3x3-gap'],
    ]);
    // A view's type changed: its icon follows (one chosen for it would stay)
    const list = (await (await page.request.get(`/api/pages/${id}/database`)).json()).views[2];
    expect((await page.request.patch(`/api/database-views/${list.id}`, { data: { type: 'BOARD' } })).status()).toBe(200);
    expect((await (await page.request.get(`/api/pages/${id}/database`)).json()).views[2].icon).toBe('icon:kanban');
    // One saved before, with the table's icon as every view was: its tab has its type's
    await page.request.post(`/api/pages/${id}/database/views`, { data: { name: 'Old board', type: 'BOARD', icon: 'icon:table', config: {} } });
    await page.reload();
    const iconOf = (tab: string) => main(page).locator('.db-view-tab', { hasText: tab }).locator('.db-view-tab__icon').innerHTML();
    await expect.poll(() => iconOf('Old board')).toBe(await iconOf('List'));
    expect(await iconOf('Old board')).not.toBe(await iconOf('Table 2'));
  });
});
