import type { Page } from '@playwright/test';
import { test, expect, createPage, unique } from './fixtures';
import { main } from './database-helpers';

// Editing a column from its menu: its name, its choices, its type and back, and where a relation links.

const fieldsOf = async (page: Page, id: string) => (await (await page.request.get(`/api/pages/${id}/database`)).json()).fields as any[];
const rowsOf = async (page: Page, id: string) => (await (await page.request.get(`/api/pages/${id}/database`)).json()).rows as any[];
const addField = async (page: Page, id: string, data: Record<string, unknown>) => (await page.request.post(`/api/pages/${id}/database/fields`, { data })).json();
const addRow = async (page: Page, id: string, data: Record<string, unknown>) => (await page.request.post(`/api/pages/${id}/database/rows`, { data: { data } })).json();
const nameFieldId = async (page: Page, id: string) => (await fieldsOf(page, id)).find((f) => f.name === 'Name').id;

const menu = (page: Page) => page.locator('.db-field-menu');
const openColumn = (page: Page, name: string) => main(page).locator('thead th', { hasText: name }).locator('button').first().click();
const valuesOf = (page: Page, selector: string) => page.locator(selector).evaluateAll((els) => els.map((el) => (el as HTMLInputElement).value));
const closeMenu = async (page: Page) => {
  await page.mouse.click(5, 300);
  await expect(menu(page)).toBeHidden();
};

test.describe('editing a column', () => {
  test("a column's name: blank keeps it, one another column has isn't taken, Escape keeps what's typed", async ({ alice: page, workspaceId }) => {
    const id = await createPage(page, workspaceId, { kind: 'DATABASE' });
    await addField(page, id, { name: 'Status', type: 'TEXT' });
    await addField(page, id, { name: 'Notes', type: 'TEXT' });
    await page.goto(`/doc/${id}`);
    const name = menu(page).locator('.db-add-column-input');

    await openColumn(page, 'Status');
    await name.fill('');
    await closeMenu(page);
    await expect(main(page).locator('thead th', { hasText: 'Status' })).toBeVisible();

    await openColumn(page, 'Status');
    await name.fill('notes');
    await expect(menu(page).getByText('Another column is called "Notes"')).toBeVisible();
    await closeMenu(page);
    await expect(main(page).getByText('Another column is called "Notes": "Status" keeps its name')).toBeVisible();
    await expect(main(page).locator('thead th', { hasText: 'Status' })).toBeVisible();

    await openColumn(page, 'Status');
    await name.fill('State');
    await page.keyboard.press('Escape');
    await expect(menu(page)).toBeHidden();
    await expect(main(page).locator('thead th', { hasText: 'State' })).toBeVisible();

    // A new column isn't given a name one has either
    await main(page).locator('thead th').last().locator('button').first().click();
    await page.locator('.db-add-column-menu .db-add-column-input').fill('state');
    await expect(page.locator('.db-add-column-menu').getByText('Another column is called "State"')).toBeVisible();
    await page.locator('.db-add-column-menu .block-menu__item', { hasText: 'Number' }).click();
    await expect(page.locator('.db-add-column-menu')).toBeVisible();
    await page.keyboard.press('Escape');

    await page.waitForTimeout(1000);
    expect((await fieldsOf(page, id)).map((f) => f.name).sort()).toEqual(['Name', 'Notes', 'State']);
    // Nor through the API (MCP's columns, say)
    const clash = await page.request.post(`/api/pages/${id}/database/fields`, { data: { name: 'NOTES', type: 'TEXT' } });
    expect(clash.status()).toBe(400);
    expect((await clash.json()).message).toBe('Another column is already called "NOTES"');
  });

  test("a select's choices: one stored twice shows once, one renamed to another joins it, a blanked one is kept", async ({ alice: page, workspaceId }) => {
    const id = await createPage(page, workspaceId, { kind: 'DATABASE' });
    const status = await addField(page, id, { name: 'Status', type: 'SELECT', options: { choices: [{ value: 'Open' }, { value: 'Open' }, { value: 'Started' }, { value: 'Done' }] } });
    const name = await nameFieldId(page, id);
    for (const [title, value] of [['One', 'Open'], ['Two', 'Started'], ['Three', 'Done']]) await addRow(page, id, { [name]: title, [status.id]: value });
    await page.goto(`/doc/${id}`);
    const statusOf = (n: number) => main(page).locator('tbody tr').nth(n).locator('select.db-cell-input');
    await expect(statusOf(1)).toHaveValue('Started');

    await openColumn(page, 'Status');
    await page.getByRole('button', { name: /^Opt\s*Options/ }).click();
    const options = page.locator('.db-option-row');
    await expect(options).toHaveCount(3);
    await options.nth(1).locator('.db-option-input').fill('open');
    await expect(options.nth(1).locator('.db-option-note')).toHaveText('Joins "Open", with its cells');
    await options.nth(2).locator('.db-option-input').fill('');
    await expect(options.nth(2).locator('.db-option-note')).toHaveText('Kept as "Done": use × to remove it');
    await closeMenu(page);

    await expect(statusOf(0)).toHaveValue('Open');
    await expect(statusOf(1)).toHaveValue('Open');
    await expect(statusOf(2)).toHaveValue('Done');
    await page.waitForTimeout(1000);
    await page.reload();
    await expect(statusOf(1)).toHaveValue('Open');
    await openColumn(page, 'Status');
    await page.getByRole('button', { name: /^Opt\s*Options/ }).click();
    await expect.poll(() => valuesOf(page, '.db-option-row .db-option-input')).toEqual(['Open', 'Done']);
  });

  test("a select changed to text and back has its choices back, colours and order", async ({ alice: page, workspaceId }) => {
    const id = await createPage(page, workspaceId, { kind: 'DATABASE' });
    const choices = [{ value: 'Low', color: '#22c55e' }, { value: 'High', color: '#ef4444' }, { value: 'Medium', color: '#eab308' }];
    const priority = await addField(page, id, { name: 'Priority', type: 'SELECT', options: { choices } });
    await addRow(page, id, { [await nameFieldId(page, id)]: 'One', [priority.id]: 'High' });
    await page.goto(`/doc/${id}`);
    const changeType = async (type: string) => {
      await openColumn(page, 'Priority');
      await menu(page).locator('.block-menu__item', { hasText: /^Ty\s*Type/ }).click();
      await menu(page).locator('.block-menu__item', { hasText: new RegExp(`^\\S+\\s*${type}`) }).first().click();
      await expect(menu(page)).toBeHidden();
    };
    await changeType('Text');
    await expect(main(page).locator('tbody tr').first().locator('.db-cell-input').nth(1)).toHaveValue('High');
    await changeType('Select');
    await openColumn(page, 'Priority');
    await page.getByRole('button', { name: /^Opt\s*Options/ }).click();
    await expect.poll(() => valuesOf(page, '.db-option-row .db-option-input')).toEqual(['Low', 'High', 'Medium']);
    await expect.poll(() => valuesOf(page, '.db-option-row .db-option-color')).toEqual(['#22c55e', '#ef4444', '#eab308']);
  });

  test('a new relation column asks which database, telling apart ones of the same name', async ({ alice: page, workspaceId }) => {
    const tasks = unique('Tasks');
    const projects = await createPage(page, workspaceId, { title: unique('Projects') });
    const topTasks = await createPage(page, workspaceId, { title: tasks, kind: 'DATABASE' });
    const innerTasks = await createPage(page, workspaceId, { title: tasks, kind: 'DATABASE', parentId: projects });
    const id = await createPage(page, workspaceId, { title: unique('Visits'), kind: 'DATABASE' });
    await page.goto(`/doc/${id}`);
    await expect(main(page).getByRole('button', { name: 'Add row' })).toBeVisible();
    await main(page).locator('thead th').last().locator('button').first().click();
    await page.locator('.db-add-column-menu .block-menu__item', { hasText: 'Relation' }).click();
    const choices = page.locator('.db-add-column-menu .block-menu__item');
    await expect(choices.filter({ hasText: 'Top level' })).toHaveCount(1);
    await expect(choices.filter({ hasText: /^Rel\s*.*in Projects/ })).toHaveCount(1);
    await choices.filter({ hasText: /in Projects/ }).click();
    await expect(main(page).locator('thead th')).toHaveCount(3);
    await page.waitForTimeout(1000);
    const relation = (await fieldsOf(page, id)).find((f) => f.type === 'RELATION');
    expect(relation.options.relation.pageId).toBe(innerTasks);
    expect(relation.options.relation.pageId).not.toBe(topTasks);
  });

  test("a relation's links follow it: one link each keeps the first, another database clears them (asked first)", async ({ alice: page, workspaceId }) => {
    const zones = await createPage(page, workspaceId, { title: unique('Zones'), kind: 'DATABASE' });
    const exhibitsTitle = unique('Exhibits');
    await createPage(page, workspaceId, { title: exhibitsTitle, kind: 'DATABASE' });
    const zoneName = await nameFieldId(page, zones);
    const a = await addRow(page, zones, { [zoneName]: 'Zone A' });
    const b = await addRow(page, zones, { [zoneName]: 'Zone B' });
    const id = await createPage(page, workspaceId, { title: unique('Visits'), kind: 'DATABASE' });
    const place = await addField(page, id, { name: 'Place', type: 'RELATION', options: { relation: { pageId: zones, allowMultiple: true } } });
    await addRow(page, id, { [await nameFieldId(page, id)]: 'Trip', [place.id]: [a.row?.id ?? a.id, b.row?.id ?? b.id] });
    await page.goto(`/doc/${id}`);
    const pills = main(page).locator('tbody tr').first().locator('.db-relation-pill');
    await expect(pills).toHaveCount(2);
    const openRelation = async () => {
      await openColumn(page, 'Place');
      await menu(page).locator('.block-menu__item', { hasText: 'Relation' }).first().click();
    };
    const dialogs: string[] = [];
    page.on('dialog', (dialog) => {
      dialogs.push(dialog.message());
      void dialog.accept();
    });

    await openRelation();
    await menu(page).getByText('Allow multiple').click();
    await closeMenu(page);
    expect(dialogs.pop()).toBe('1 row links to more than one row. With one link each, they keep only the first.');
    await expect(pills).toHaveCount(1);
    await expect(pills).toHaveText('Zone A');

    await openRelation();
    await menu(page).locator('.db-relation-settings__field select').selectOption({ label: exhibitsTitle });
    await closeMenu(page);
    expect(dialogs.pop()).toMatch(/^1 row links to rows in .*Zones.*\. Changing the database removes those links\.$/);
    await expect(pills).toHaveCount(0);
    await page.waitForTimeout(1000);
    expect((await rowsOf(page, id))[0].data[place.id] ?? null).toBeNull();
  });
});
