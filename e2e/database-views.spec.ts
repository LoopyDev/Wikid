import { test, expect, createPage, openPage, unique, editor, waitForAllSaved } from './fixtures';
import { main, chooseRelation, rowNames, newDatabaseFromSidebar, addNamedRow, openViewOptions, closeViewOptions } from './database-helpers';

// A database's saved views: filters and sorts, gallery and list views, and each view's menu.

test.describe('database views', () => {
  test('a saved view filters and sorts rows, and keeps its settings', async ({ alice: page, workspaceId }) => {
    await openPage(page, await createPage(page, workspaceId));
    const id = await newDatabaseFromSidebar(page, unique('Fruit'));
    for (const name of ['Banana', 'Apple', 'Cherry']) await addNamedRow(page, id, name);
    const views = async () => (await (await page.request.get(`/api/pages/${id}/database`)).json()).views ?? [];

    await main(page).getByRole('button', { name: 'Create form view' }).click();
    await page.locator('.block-menu__item', { hasText: 'Filter & sort rows' }).click();
    await expect.poll(async () => (await views()).map((v: any) => v.name)).toEqual(['Table 2']);

    // Filter: Name is Banana.
    await main(page).getByRole('button', { name: 'Filter', exact: true }).click();
    const config = page.locator('.db-view-config-menu');
    await config.getByRole('button', { name: '+ Add filter' }).click();
    await config.getByPlaceholder('Value').fill('Banana');
    await expect(rowNames(page)).toHaveCount(1);
    await expect(rowNames(page).nth(0)).toHaveValue('Banana');
    await config.getByRole('button', { name: 'Remove filter' }).click();
    await expect(rowNames(page)).toHaveCount(3);
    await page.keyboard.press('Escape');
    await page.mouse.click(5, 5);

    // Sort: Name, descending.
    await main(page).getByRole('button', { name: 'Sort', exact: true }).click();
    await config.getByRole('button', { name: '+ Add sort' }).click();
    await config.locator('select').nth(1).selectOption('desc');
    const shown = async () => Promise.all((await rowNames(page).all()).map((input) => input.inputValue()));
    await expect.poll(shown).toEqual(['Cherry', 'Banana', 'Apple']);

    // The sort is saved with the view.
    await expect.poll(async () => (await views())[0]?.config?.sorts?.[0]?.direction).toBe('desc');
  });

  test('a select filtered by "is any of" several choices, or "is none of" them', async ({ alice: page, workspaceId }) => {
    const id = await createPage(page, workspaceId, { kind: 'DATABASE', title: unique('Tasks') });
    const db = await (await page.request.get(`/api/pages/${id}/database`)).json();
    const name = db.fields.find((f: any) => f.name === 'Name').id;
    const status = (await (await page.request.post(`/api/pages/${id}/database/fields`, { data: { name: 'Status', type: 'SELECT', options: { choices: ['To do', 'Doing', 'Done'] } } })).json()).id as string;
    for (const [title, value] of [['Write', 'To do'], ['Test', 'Doing'], ['Ship', 'Done'], ['Someday', null]] as const) {
      await page.request.post(`/api/pages/${id}/database/rows`, { data: { data: { [name]: title, ...(value ? { [status]: value } : {}) } } });
    }
    expect((await page.request.post(`/api/pages/${id}/database/views`, { data: { name: 'Mine', type: 'TABLE', config: {} } })).status()).toBe(201);
    const views = async () => (await (await page.request.get(`/api/pages/${id}/database`)).json()).views;
    await page.goto(`/doc/${id}`);
    await main(page).getByRole('button', { name: 'Mine' }).click();
    // (The names: each row's first cell)
    const shown = async () =>
      (await Promise.all((await main(page).locator('tbody tr').all()).map((row) => row.locator('.db-cell-input').first().inputValue()))).sort();
    await expect.poll(shown).toEqual(['Ship', 'Someday', 'Test', 'Write']);

    await main(page).getByRole('button', { name: 'Filter', exact: true }).click();
    const config = page.locator('.db-view-config-menu');
    await config.getByRole('button', { name: '+ Add filter' }).click();
    const rule = config.locator('.db-view-config__rule');
    await rule.locator('select').nth(0).selectOption({ label: 'Status' });
    // "is Doing", then "is any of": Doing stays picked
    await rule.locator('select').nth(1).selectOption('is');
    await rule.locator('select').nth(2).selectOption('Doing');
    await expect.poll(shown).toEqual(['Test']);
    await rule.locator('select').nth(1).selectOption({ label: 'is any of' });
    const choices = rule.getByRole('group', { name: 'Status is any of' });
    await expect(choices.getByRole('checkbox', { name: 'Doing' })).toBeChecked();
    await choices.getByRole('checkbox', { name: 'Done' }).check();
    await expect.poll(shown).toEqual(['Ship', 'Test']);
    await choices.getByRole('checkbox', { name: 'Doing' }).uncheck();
    await expect.poll(shown).toEqual(['Ship']);
    // "is none of" the same: the others, and the row with none
    await rule.locator('select').nth(1).selectOption({ label: 'is none of' });
    await expect(rule.getByRole('group', { name: 'Status is none of' }).getByRole('checkbox', { name: 'Done' })).toBeChecked();
    await expect.poll(shown).toEqual(['Someday', 'Test', 'Write']);
    // Saved with the view, the choices as a list
    await expect.poll(async () => (await views())[0]?.config?.filters?.rules?.[0]).toEqual({ fieldId: status, operator: 'is_none_of', value: ['Done'] });
    // A choice renamed since it was picked: still shown, ticked, so it can be unticked
    const statusField = (await (await page.request.get(`/api/pages/${id}/database`)).json()).fields.find((f: any) => f.id === status);
    await page.request.patch(`/api/database-fields/${status}`, { data: { options: { ...statusField.options, choices: ['To do', 'Doing', 'Shipped'] } } });
    await page.reload();
    await main(page).getByRole('button', { name: 'Mine' }).click();
    await main(page).getByRole('button', { name: 'Filter 1' }).click();
    const gone = config.locator('.db-view-config__choice', { hasText: 'no longer a choice' });
    await expect(gone).toContainText('Done');
    await expect(gone.getByRole('checkbox')).toBeChecked();
    // Every choice unticked: no filter (and the one that's gone goes from the list: clicked, not
    // "unchecked", which would wait to see it unticked)
    await gone.getByRole('checkbox').click();
    await expect.poll(async () => (await views())[0]?.config?.filters?.rules?.[0]?.value).toEqual([]);
    await expect(gone).toHaveCount(0);
  });

  test("a gallery's cover lists linked rows that open, up to a set number, and its cards show the columns chosen", async ({ alice: page, workspaceId }) => {
    const projects = await createPage(page, workspaceId, { title: unique('Projects'), kind: 'DATABASE' });
    const tasksTitle = unique('Tasks');
    const tasks = await createPage(page, workspaceId, { title: tasksTitle, kind: 'DATABASE' });
    await page.goto(`/doc/${projects}`);
    await expect(main(page).getByRole('button', { name: 'Add row' })).toBeVisible();
    await addNamedRow(page, projects, 'Website');

    const taskNames = ['Brief', 'Copy', 'Design', 'Build', 'Launch'];
    await page.goto(`/doc/${tasks}`);
    await expect(main(page).getByRole('button', { name: 'Add row' })).toBeVisible();
    for (const name of taskNames) await addNamedRow(page, tasks, name);
    await main(page).locator('thead th').last().locator('button').first().click();
    await page.locator('.db-add-column-menu .block-menu__item', { hasText: 'Relation' }).click();
    await expect(main(page).locator('thead th')).toHaveCount(3);
    for (let row = 0; row < taskNames.length; row += 1) await chooseRelation(page, row, 'Website');

    // Projects: a "Linked from" column, a Notes column, and a gallery with the linked tasks as its cover
    await page.goto(`/doc/${projects}`);
    await expect(main(page).getByRole('button', { name: 'Add row' })).toBeVisible();
    await main(page).locator('thead th').last().locator('button').first().click();
    await page.locator('.db-add-column-menu .block-menu__item', { hasText: 'Linked from' }).click();
    // The column in, and the menu gone, before it's opened again (a click as it closes toggled it shut)
    await expect(main(page).locator('thead th')).toHaveCount(3);
    await expect(page.locator('.db-add-column-menu')).toHaveCount(0);
    await main(page).locator('thead th').last().locator('button').first().click();
    await page.locator('.db-add-column-menu input').fill('Notes');
    await page.locator('.db-add-column-menu .block-menu__item', { hasText: 'Text' }).click();
    await expect(main(page).locator('thead th')).toHaveCount(4);
    expect((await page.request.post(`/api/pages/${projects}/database/views`, { data: { name: 'Cards', type: 'GALLERY', config: {} } })).status()).toBe(201);
    // (Something in Notes: a card leaves out a field with nothing in it)
    const { fields: projectFields, rows: projectRows } = await (await page.request.get(`/api/pages/${projects}/database`)).json();
    const notesId = projectFields.find((f: any) => f.name === 'Notes').id;
    expect((await page.request.patch(`/api/database-rows/${projectRows[0].id}`, { data: { cells: { [notesId]: 'Launch in May' } } })).status()).toBe(200);
    await page.reload();
    await main(page).getByRole('button', { name: 'Cards' }).click();
    await openViewOptions(page);
    await main(page).getByLabel('Cover').selectOption({ label: tasksTitle });
    await closeViewOptions(page);

    const card = main(page).locator('.db-gallery__card').first();
    const cells = card.locator('.db-gallery__cover-item:not(.db-gallery__cover-more)');
    const more = card.locator('.db-gallery__cover-more');
    // Named after its column, then three, then "Show more" for the rest
    await expect(card.locator('.db-gallery__cover-label')).toHaveText(tasksTitle);
    await expect(cells).toHaveCount(3);
    await expect(more).toHaveText('Show 2 more');
    await more.click();
    await expect(cells).toHaveCount(5);
    await expect(more).toHaveText('Show less');
    await more.click();
    await expect(cells).toHaveCount(3);
    // Four at a time
    await openViewOptions(page);
    await main(page).getByLabel('Linked rows shown on a card before Show more').fill('4');
    await main(page).getByLabel('Linked rows shown on a card before Show more').press('Tab');
    await closeViewOptions(page);
    await expect(cells).toHaveCount(4);
    await expect(more).toHaveText('Show 1 more');

    // The card shows Notes, until it's unticked
    await expect(card.locator('.db-gallery__field-name')).toHaveText(['Notes']);
    await openViewOptions(page);
    await main(page).locator('.db-card-fields__option', { hasText: 'Notes' }).locator('input').uncheck();
    await expect(card.locator('.db-gallery__field')).toHaveCount(0);

    // Kept with the view
    await waitForAllSaved(page);
    await page.reload();
    await main(page).getByRole('button', { name: 'Cards' }).click();
    await expect(cells).toHaveCount(4);
    await expect(card.locator('.db-gallery__field')).toHaveCount(0);

    // A cell opens that task
    const first = (await cells.first().textContent())!.trim();
    await cells.first().click();
    await expect(page.locator('.page-overlay .page-overlay__title-input')).toHaveValue(first);
  });

  test('a list view shows a row per line with the properties chosen, here and in a page block', async ({ alice: page, workspaceId }) => {
    const db = await createPage(page, workspaceId, { title: unique('Reading'), kind: 'DATABASE' });
    const database = await (await page.request.get(`/api/pages/${db}/database`)).json();
    const nameField = database.fields.find((f: any) => f.name === 'Name').id;
    const notes = await (await page.request.post(`/api/pages/${db}/database/fields`, { data: { name: 'Notes', type: 'TEXT' } })).json();
    for (const [name, note] of [['Dune', 'Re-read'], ['Emma', 'Next']]) {
      await page.request.post(`/api/pages/${db}/database/rows`, { data: { data: { [nameField]: name, [notes.id]: note } } });
    }
    await page.goto(`/doc/${db}`);
    await expect(main(page).getByRole('button', { name: 'Add row' })).toBeVisible();

    // A list view, from the add-view menu
    await main(page).getByRole('button', { name: 'Create form view' }).click();
    await page.locator('.block-menu__item', { hasText: 'One row per line' }).click();
    const rows = main(page).locator('.db-list__row');
    await expect(rows).toHaveCount(2);
    await expect(rows.locator('.db-list__name')).toHaveText(['Dune', 'Emma']);
    // No properties until chosen
    await expect(rows.locator('.db-list__property')).toHaveCount(0);
    await main(page).locator('.db-card-fields__toggle', { hasText: 'Properties' }).click();
    await main(page).locator('.db-card-fields__option', { hasText: 'Notes' }).locator('input').check();
    await expect(rows.locator('.db-list__property')).toHaveText(['Re-read', 'Next']);
    // The menu closes on a click elsewhere
    await page.mouse.click(5, 5);
    await expect(main(page).locator('.db-card-fields__menu')).toBeHidden();

    // A row's title opens it
    await rows.first().locator('.db-list__title').click();
    await expect(page.locator('.page-overlay .page-overlay__title-input')).toHaveValue('Dune');
    await page.keyboard.press('Escape');
    await expect(page.locator('.page-overlay')).toHaveCount(0);

    // In a page's database view block, chosen from its views
    await waitForAllSaved(page);
    const doc = await createPage(page, workspaceId, { title: unique('Shelf') });
    await openPage(page, doc);
    await page.evaluate((pageId) => {
      (document.querySelector('.ProseMirror') as any).editor.chain().focus('end').insertContent({ type: 'databaseView', attrs: { pageId } }).run();
    }, db);
    const block = page.locator('.ce-database-view');
    await block.locator('.ce-database-view__view-select').selectOption({ label: 'List' });
    await expect(block.locator('.db-list__row .db-list__name')).toHaveText(['Dune', 'Emma']);
    await expect(block.locator('.db-list__row .db-list__property')).toHaveText(['Re-read', 'Next']);
  });

  test("a view is renamed and deleted from its own menu, not the filter menu", async ({ alice: page, workspaceId }) => {
    await openPage(page, await createPage(page, workspaceId));
    const id = await newDatabaseFromSidebar(page, unique('Views'));
    const views = async () => ((await (await page.request.get(`/api/pages/${id}/database`)).json()).views ?? []).map((v: any) => v.name);
    await main(page).getByRole('button', { name: 'Create form view' }).click();
    await page.locator('.block-menu__item', { hasText: 'Filter & sort rows' }).click();
    await expect.poll(views).toEqual(['Table 2']);

    // Not in the filter menu any more
    await main(page).getByRole('button', { name: 'Filter', exact: true }).click();
    await expect(page.locator('.db-view-config-menu')).toBeVisible();
    await expect(page.locator('.db-view-config-menu').getByRole('button', { name: 'Delete view' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.mouse.click(5, 5);

    // The view's ⋯ renames it
    const menu = page.locator('.db-view-menu');
    page.once('dialog', (dialog) => dialog.accept('Open tasks'));
    await main(page).getByRole('button', { name: 'Table 2 view options' }).click();
    await menu.getByRole('button', { name: 'Rename view' }).click();
    await expect(main(page).locator('.db-view-tab', { hasText: 'Open tasks' })).toBeVisible();
    await expect.poll(views).toEqual(['Open tasks']);

    // A right-click on its tab opens the same menu, which deletes it
    await main(page).locator('.db-view-tab', { hasText: 'Open tasks' }).click({ button: 'right' });
    page.once('dialog', (dialog) => dialog.accept());
    await menu.getByRole('button', { name: 'Delete view' }).click();
    await expect(main(page).locator('.db-view-tab', { hasText: 'Open tasks' })).toHaveCount(0);
    await expect.poll(views).toEqual([]);
  });
  test("a view renamed and changed in the same moment keeps both, though the page is reloaded straight after", async ({ alice: page, workspaceId }) => {
    const db = await createPage(page, workspaceId, { title: unique('Quick'), kind: 'DATABASE' });
    const status = await (
      await page.request.post(`/api/pages/${db}/database/fields`, { data: { name: 'Status', type: 'SELECT', options: { choices: [{ value: 'To do', color: '#ff0000' }] } } })
    ).json();
    await page.request.post(`/api/pages/${db}/database/views`, { data: { name: 'Board', type: 'BOARD', config: { groupFieldId: status.id } } });
    const view = async () => ((await (await page.request.get(`/api/pages/${db}/database`)).json()).views ?? [])[0];
    await page.goto(`/doc/${db}`);
    await main(page).getByRole('button', { name: 'Board' }).click();

    // Renamed, then its cards coloured, then the page reloaded: all within the moment a save waits
    page.once('dialog', (dialog) => dialog.accept('Sprint'));
    await main(page).getByRole('button', { name: 'Board view options' }).click();
    await page.locator('.db-view-menu').getByRole('button', { name: 'Rename view' }).click();
    await openViewOptions(page);
    await main(page).getByLabel('Colour cards by').selectOption('Status');
    await page.reload();
    await expect.poll(view).toMatchObject({ name: 'Sprint', config: { groupFieldId: status.id, cardColorFieldId: status.id } });
  });

  test("a view's settings stay as chosen when its saves overlap", async ({ alice: page, workspaceId }) => {
    const db = await createPage(page, workspaceId, { title: unique('Overlap'), kind: 'DATABASE' });
    const database = await (await page.request.get(`/api/pages/${db}/database`)).json();
    const nameField = database.fields.find((f: any) => f.name === 'Name').id;
    const notes = await (await page.request.post(`/api/pages/${db}/database/fields`, { data: { name: 'Notes', type: 'TEXT' } })).json();
    const status = await (await page.request.post(`/api/pages/${db}/database/fields`, { data: { name: 'Status', type: 'TEXT' } })).json();
    await page.request.post(`/api/pages/${db}/database/rows`, { data: { data: { [nameField]: 'Dune', [notes.id]: 'Re-read', [status.id]: 'Done' } } });
    await page.request.post(`/api/pages/${db}/database/views`, { data: { name: 'Books', type: 'LIST', config: {} } });
    await page.goto(`/doc/${db}`);
    await main(page).getByRole('button', { name: 'Books' }).click();

    // The first save's reply comes back late, after the second's
    let held = false;
    await page.route(/\/api\/database-views\//, async (route) => {
      if (route.request().method() === 'PATCH' && !held) {
        held = true;
        const response = await route.fetch();
        await new Promise((resolve) => setTimeout(resolve, 2500));
        await route.fulfill({ response });
        return;
      }
      await route.continue();
    });
    const option = (name: string) => main(page).locator('.db-card-fields__option', { hasText: name }).locator('input');
    const properties = main(page).locator('.db-list__row').first().locator('.db-list__property');
    await main(page).locator('.db-card-fields__toggle', { hasText: 'Properties' }).click();
    await option('Notes').check();
    await expect.poll(() => held).toBe(true);
    await option('Status').check();
    await expect(properties).toHaveText(['Re-read', 'Done']);
    // Once the late reply is in, both still show
    await page.waitForTimeout(3500);
    await expect(properties).toHaveText(['Re-read', 'Done']);
  });
  test("a number typed into a gallery's Show box stays, though another save's reply lands meanwhile", async ({ alice: page, workspaceId }) => {
    const api = page.request;
    const projects = await createPage(page, workspaceId, { title: unique('Projects'), kind: 'DATABASE' });
    const tasks = await createPage(page, workspaceId, { title: unique('Tasks'), kind: 'DATABASE' });
    const titleOf = async (id: string) => (await (await api.get(`/api/pages/${id}/database`)).json()).fields.find((f: any) => f.name === 'Name').id;
    const projectName = await titleOf(projects);
    const taskName = await titleOf(tasks);
    const website = await (await api.post(`/api/pages/${projects}/database/rows`, { data: { data: { [projectName]: 'Website' } } })).json();
    const project = await (await api.post(`/api/pages/${tasks}/database/fields`, { data: { name: 'Project', type: 'RELATION', options: { relation: { pageId: projects } } } })).json();
    for (const name of ['Brief', 'Copy', 'Design', 'Build', 'Launch']) {
      await api.post(`/api/pages/${tasks}/database/rows`, { data: { data: { [taskName]: name, [project.id]: website.id } } });
    }
    const linked = await (await api.post(`/api/pages/${projects}/database/fields`, {
      data: { name: 'Tasks', type: 'LINKED_FROM', options: { linkedFrom: { pageId: tasks, fieldId: project.id } } },
    })).json();
    await api.post(`/api/pages/${projects}/database/fields`, { data: { name: 'Notes', type: 'TEXT' } });
    await api.post(`/api/pages/${projects}/database/views`, { data: { name: 'Cards', type: 'GALLERY', config: { cardFieldId: linked.id } } });
    await page.goto(`/doc/${projects}`);
    await main(page).getByRole('button', { name: 'Cards' }).click();
    const cells = main(page).locator('.db-gallery__card').first().locator('.db-gallery__cover-item:not(.db-gallery__cover-more)');
    await expect(cells).toHaveCount(3);

    // Another save is on its way, and its reply comes back while the number is being typed
    let held = false;
    await page.route(/\/api\/database-views\//, async (route) => {
      if (route.request().method() === 'PATCH' && !held) {
        held = true;
        const response = await route.fetch();
        await new Promise((resolve) => setTimeout(resolve, 2000));
        await route.fulfill({ response });
        return;
      }
      await route.continue();
    });
    await openViewOptions(page);
    await main(page).locator('.db-card-fields__option', { hasText: 'Notes' }).locator('input').uncheck();
    await expect.poll(() => held).toBe(true);
    const show = main(page).getByLabel('Linked rows shown on a card before Show more');
    await show.fill('4');
    await page.waitForTimeout(2500);
    await show.press('Tab');
    await expect(show).toHaveValue('4');
    await expect(cells).toHaveCount(4);
    await expect(main(page).locator('.db-gallery__card').first().locator('.db-gallery__cover-more')).toHaveText('Show 1 more');
  });
  test("a view sorted by a select follows its choices' order, as listed, not their names", async ({ alice: page, workspaceId }) => {
    const id = await createPage(page, workspaceId, { kind: 'DATABASE', title: unique('Ranked') });
    const db = await (await page.request.get(`/api/pages/${id}/database`)).json();
    const name = db.fields.find((f: any) => f.name === 'Name').id;
    const priority = (await (await page.request.post(`/api/pages/${id}/database/fields`, { data: { name: 'Priority', type: 'SELECT', options: { choices: ['High', 'Medium', 'Low'] } } })).json()).id;
    for (const [title, value] of [['Tidy', 'Low'], ['Fix', 'High'], ['Plan', 'Medium']]) {
      await page.request.post(`/api/pages/${id}/database/rows`, { data: { data: { [name]: title, [priority]: value } } });
    }
    const config = { sorts: [{ fieldId: priority, direction: 'asc' }] };
    for (const [view, type] of [['Lines', 'LIST'], ['Lanes', 'BOARD']]) {
      expect((await page.request.post(`/api/pages/${id}/database/views`, { data: { name: view, type, config } })).status()).toBe(201);
    }
    await page.goto(`/doc/${id}`);
    await main(page).getByRole('button', { name: 'Lines' }).click();
    await expect(main(page).locator('.db-list__name')).toHaveText(['Fix', 'Plan', 'Tidy']);
    // A board's cards in it too
    await main(page).getByRole('button', { name: 'Lanes' }).click();
    await expect(main(page).locator('.db-board__card-title')).toHaveText(['Fix', 'Plan', 'Tidy']);
  });

  test('gallery, list and board views show rows in the sort chosen, and the filter box narrows them', async ({ alice: page, workspaceId }) => {
    await openPage(page, await createPage(page, workspaceId));
    const id = await newDatabaseFromSidebar(page, unique('Fruit'));
    for (const name of ['Banana', 'Apple', 'Cherry']) await addNamedRow(page, id, name);
    for (const [name, type] of [['Cards', 'GALLERY'], ['Lines', 'LIST'], ['Lanes', 'BOARD']]) {
      expect((await page.request.post(`/api/pages/${id}/database/views`, { data: { name, type, config: {} } })).status()).toBe(201);
    }
    await page.reload();

    const sortDescending = async () => {
      await main(page).getByRole('button', { name: 'Sort', exact: true }).click();
      const config = page.locator('.db-view-config-menu');
      await config.getByRole('button', { name: '+ Add sort' }).click();
      await config.locator('select').nth(1).selectOption('desc');
      await page.keyboard.press('Escape');
      await page.mouse.click(5, 5);
    };
    const views = [
      { name: 'Cards', titles: main(page).locator('.db-gallery__title') },
      { name: 'Lines', titles: main(page).locator('.db-list__name') },
      { name: 'Lanes', titles: main(page).locator('.db-board__card-title') },
    ];
    for (const { name, titles } of views) {
      await main(page).getByRole('button', { name }).click();
      await expect(titles).toHaveText(['Banana', 'Apple', 'Cherry']);
      await sortDescending();
      await expect(titles).toHaveText(['Cherry', 'Banana', 'Apple']);
    }

    // And after a reload, from the saved view
    const saved = async () => {
      const { views: all = [] } = await (await page.request.get(`/api/pages/${id}/database`)).json();
      return all.map((view: any) => view.config?.sorts?.[0]?.direction);
    };
    await expect.poll(saved).toEqual(['desc', 'desc', 'desc']);
    await page.reload();
    await main(page).getByRole('button', { name: 'Cards' }).click();
    const cards = views[0].titles;
    await expect(cards).toHaveText(['Cherry', 'Banana', 'Apple']);

    await main(page).getByRole('button', { name: 'Filter rows' }).click();
    await main(page).getByPlaceholder('Filter rows').fill('an');
    await expect(cards).toHaveText(['Banana']);
  });

  test("a gallery's and a list's menus aren't cut off by a short view", async ({ alice: page, workspaceId }) => {
    await openPage(page, await createPage(page, workspaceId));
    await newDatabaseFromSidebar(page, unique('Short'));

    // With no rows the view is much shorter than either menu, so the bottom of the menu must still be the one on top
    const lastOptionOnTop = () => main(page).locator('.db-card-fields__menu > :last-child').evaluate((el) => {
      const box = el.getBoundingClientRect();
      const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      return !!top && el.contains(top);
    });

    await main(page).getByRole('button', { name: 'Create form view' }).click();
    await page.locator('.block-menu__item', { hasText: 'Gallery' }).click();
    await openViewOptions(page);
    expect(await lastOptionOnTop()).toBe(true);
    await page.mouse.click(5, 5);

    await main(page).getByRole('button', { name: 'Create form view' }).click();
    await page.locator('.block-menu__item', { hasText: 'One row per line' }).click();
    await main(page).locator('.db-card-fields__toggle', { hasText: 'Properties' }).click();
    expect(await lastOptionOnTop()).toBe(true);
  });

  test("a gallery can show its colours: a card's own, its select values' and its linked rows'", async ({ alice: page, workspaceId }) => {
    const api = page.request;
    const titleOf = async (id: string) => (await (await api.get(`/api/pages/${id}/database`)).json()).fields.find((f: any) => f.name === 'Name').id;
    const zones = await createPage(page, workspaceId, { title: unique('Thematic zones'), kind: 'DATABASE' });
    const exhibits = await createPage(page, workspaceId, { title: unique('Exhibits'), kind: 'DATABASE' });
    const egypt = await (await api.post(`/api/pages/${zones}/database/rows`, { data: { data: { [await titleOf(zones)]: 'Ancient Egypt', __color: '#f97316' } } })).json();
    const floor = await (await api.post(`/api/pages/${exhibits}/database/fields`, {
      data: { name: 'Floor', type: 'SELECT', options: { choices: [{ value: 'Ground', color: '#22c55e' }] } },
    })).json();
    const zone = await (await api.post(`/api/pages/${exhibits}/database/fields`, { data: { name: 'Zone', type: 'RELATION', options: { relation: { pageId: zones } } } })).json();
    await api.post(`/api/pages/${exhibits}/database/rows`, {
      data: { data: { [await titleOf(exhibits)]: 'Mummy case', [floor.id]: 'Ground', [zone.id]: egypt.id, __color: '#0ea5e9' } },
    });
    await api.post(`/api/pages/${exhibits}/database/views`, { data: { name: 'Cards', type: 'GALLERY', config: {} } });
    await page.goto(`/doc/${exhibits}`);
    await main(page).getByRole('button', { name: 'Cards' }).click();

    const card = main(page).locator('.db-gallery__card').first();
    const value = (name: string) => card.locator('.db-gallery__field', { hasText: name }).locator('.db-gallery__field-value');
    // Plain, until asked
    await expect(value('Floor')).toHaveText('Ground');
    await expect(value('Floor').locator('.db-multi-pill')).toHaveCount(0);
    await expect(value('Zone')).toHaveText('Ancient Egypt');

    await openViewOptions(page);
    await main(page).locator('.db-card-fields__option', { hasText: 'Show colours' }).locator('input').check();
    await expect(card).toHaveCSS('border-left-color', 'rgb(14, 165, 233)');
    await expect(value('Floor').locator('.db-multi-pill')).toHaveCSS('background-color', 'rgba(34, 197, 94, 0.18)');
    await expect(value('Zone').locator('.db-multi-pill')).toHaveCSS('background-color', 'rgba(249, 115, 22, 0.18)');

    // Kept with the view
    await waitForAllSaved(page);
    await page.reload();
    await main(page).getByRole('button', { name: 'Cards' }).click();
    await expect(card).toHaveCSS('border-left-color', 'rgb(14, 165, 233)');
    // The zone's pill opens that zone
    await value('Zone').locator('.db-relation-pill').click();
    await expect(page.locator('.page-overlay .page-overlay__title-input')).toHaveValue('Ancient Egypt');
    await page.keyboard.press('Escape');

    // And off again
    await openViewOptions(page);
    await main(page).locator('.db-card-fields__option', { hasText: 'Show colours' }).locator('input').uncheck();
    await expect(value('Floor').locator('.db-multi-pill')).toHaveCount(0);
  });

  test('a database opens on the view chosen for it, for everyone, until the Table is chosen again', async ({ alice: page, bob, workspaceId }) => {
    const db = await createPage(page, workspaceId, { title: unique('Tasks'), kind: 'DATABASE' });
    for (const [name, type] of [['Board', 'BOARD'], ['Cards', 'GALLERY']]) {
      expect((await page.request.post(`/api/pages/${db}/database/views`, { data: { name, type, config: {} } })).status()).toBe(201);
    }
    const database = async () => (await page.request.get(`/api/pages/${db}/database`)).json();
    const tab = (name: string) => main(page).locator('.db-view-tab', { hasText: name });
    const menu = page.locator('.db-view-menu');
    await page.goto(`/doc/${db}`);
    await expect(tab('Table')).toHaveAttribute('aria-current', 'page');

    await tab('Cards').click();
    await main(page).getByRole('button', { name: 'Cards view options' }).click();
    await menu.getByRole('button', { name: /Open on this view/ }).click();
    await expect.poll(async () => (await database()).defaultViewId).toBe((await database()).views.find((v: any) => v.name === 'Cards').id);

    // Opened again, it's on Cards, though the Table was the one shown last
    await tab('Table').click();
    await page.reload();
    await expect(tab('Cards')).toHaveAttribute('aria-current', 'page');
    await expect(tab('Cards')).toHaveAttribute('title', 'Cards (the database opens on this view)');
    await bob.goto(`/doc/${db}`);
    await expect(main(bob).locator('.db-view-tab', { hasText: 'Cards' })).toHaveAttribute('aria-current', 'page');
    // A copy opens on its own Cards
    const copy = (await (await page.request.post(`/api/pages/${db}/duplicate`, { data: {} })).json()).id;
    const copied = await (await page.request.get(`/api/pages/${copy}/database`)).json();
    expect(copied.views.find((v: any) => v.id === copied.defaultViewId)?.name).toBe('Cards');

    // Back to the Table
    await main(page).getByRole('button', { name: 'Cards view options' }).click();
    await menu.getByRole('button', { name: /Open on the Table instead/ }).click();
    await expect.poll(async () => (await database()).defaultViewId).toBeNull();
    await page.reload();
    await expect(tab('Table')).toHaveAttribute('aria-current', 'page');

    // The view it opens on deleted: it opens on the Table
    const board = (await database()).views.find((v: any) => v.name === 'Board').id;
    expect((await page.request.patch(`/api/database-views/${board}`, { data: { isDefault: true } })).status()).toBe(200);
    expect((await page.request.delete(`/api/database-views/${board}`)).status()).toBe(200);
    expect((await database()).defaultViewId).toBeNull();
    await page.reload();
    await expect(tab('Table')).toHaveAttribute('aria-current', 'page');

    // A change refused leaves it as it was; a view can be made the one it opens on
    const cards = (await database()).views.find((v: any) => v.name === 'Cards').id;
    expect((await page.request.patch(`/api/database-views/${cards}`, { data: { isDefault: true, configPatch: 'bad' } })).status()).toBe(400);
    expect((await database()).defaultViewId).toBeNull();
    const made = await (await page.request.post(`/api/pages/${db}/database/views`, { data: { name: 'Mine', isDefault: true } })).json();
    expect((await database()).defaultViewId).toBe(made.id);
  });
});
