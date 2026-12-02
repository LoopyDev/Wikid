import type { Page } from '@playwright/test';
import { test, expect, createPage, unique } from './fixtures';
import { main } from './database-helpers';

// The search box, sorting and filters, over every kind of column.

const addField = async (page: Page, id: string, data: Record<string, unknown>) => (await (await page.request.post(`/api/pages/${id}/database/fields`, { data })).json()).id as string;
const addRow = async (page: Page, id: string, data: Record<string, unknown>) => {
  const res = await (await page.request.post(`/api/pages/${id}/database/rows`, { data: { data } })).json();
  return (res.row?.id ?? res.id) as string;
};
const nameField = async (page: Page, id: string) => (await (await page.request.get(`/api/pages/${id}/database`)).json()).fields.find((f: any) => f.name === 'Name').id as string;
// Each row's name, top to bottom (the first cell of each)
const shownNames = (page: Page) =>
  main(page)
    .locator('tbody tr')
    .evaluateAll((rows) => rows.map((row) => (row.querySelector('.db-cell-input') as HTMLInputElement | null)?.value ?? '').filter(Boolean));

async function setUp(page: Page, workspaceId: string) {
  const zones = await createPage(page, workspaceId, { title: unique('Zones'), kind: 'DATABASE' });
  const zoneA = await addRow(page, zones, { [await nameField(page, zones)]: 'Zone A' });
  const id = await createPage(page, workspaceId, { title: unique('Exhibits'), kind: 'DATABASE' });
  // Who's signed in (from the app's start page, not the database: one open while columns are added
  // through the API can drop one, the race in "Database first opened while an API change lands")
  await page.goto('/');
  const me = await page.evaluate(() => JSON.parse(localStorage.getItem('wikid:user') || '{}').id);
  const f = {
    name: await nameField(page, id),
    tags: await addField(page, id, { name: 'Tags', type: 'MULTI_SELECT', options: { choices: [{ value: 'Art' }, { value: 'Artist' }] } }),
    owner: await addField(page, id, { name: 'Owner', type: 'PERSON' }),
    place: await addField(page, id, { name: 'Place', type: 'RELATION', options: { relation: { pageId: zones, allowMultiple: true } } }),
    due: await addField(page, id, { name: 'Due', type: 'DATE' }),
    urgent: await addField(page, id, { name: 'Urgent', type: 'CHECKBOX' }),
    score: await addField(page, id, { name: 'Score', type: 'NUMBER' }),
  };
  await addRow(page, id, { [f.name]: 'One', [f.tags]: ['Artist'], [f.owner]: [me], [f.place]: [zoneA], [f.due]: '2026-12-25', [f.urgent]: true, [f.score]: 5 });
  await addRow(page, id, { [f.name]: 'Two', [f.tags]: ['Art'], [f.due]: '2026-01-10', [f.score]: 2 });
  await addRow(page, id, { [f.name]: 'Three' });
  return { id, f };
}

test.describe('database search, sorting and filters', () => {
  test('the search box finds tags, people, linked rows, ticked checkboxes, and dates as they are shown', async ({ alice: page, workspaceId }) => {
    const { id } = await setUp(page, workspaceId);
    await page.goto(`/doc/${id}`);
    await expect.poll(() => shownNames(page)).toEqual(['One', 'Two', 'Three']);
    await main(page).getByRole('button', { name: 'Filter rows' }).click();
    const search = main(page).getByPlaceholder('Filter rows');
    const finds = async (text: string, names: string[]) => {
      await search.fill(text);
      await expect.poll(() => shownNames(page), { message: `searching "${text}"` }).toEqual(names);
    };
    await finds('artist', ['One']);
    await finds('art', ['One', 'Two']);
    await finds('alice', ['One']);
    await finds('zone a', ['One']);
    await finds('urgent', ['One']);
    // (Not part of its name: "a" would find every row with any box ticked)
    await finds('urg', []);
    // As the date box shows it here (25/12/2026, or 12/25/2026), and as stored
    await finds(await page.evaluate(() => new Date(2026, 11, 25).toLocaleDateString()), ['One']);
    await finds('2026-01-10', ['Two']);
  });

  test("a column a view hides isn't searched", async ({ alice: page, workspaceId }) => {
    const { id, f } = await setUp(page, workspaceId);
    await page.request.post(`/api/pages/${id}/database/views`, { data: { name: 'Plain', config: { hiddenFieldIds: [f.tags] } } });
    await page.goto(`/doc/${id}`);
    await main(page).getByRole('button', { name: 'Plain', exact: true }).click();
    await expect.poll(() => shownNames(page)).toEqual(['One', 'Two', 'Three']);
    await main(page).getByRole('button', { name: 'Filter rows' }).click();
    await main(page).getByPlaceholder('Filter rows').fill('artist');
    await expect.poll(() => shownNames(page)).toEqual([]);
  });

  test('empty cells go last, sorted either way', async ({ alice: page, workspaceId }) => {
    const { id, f } = await setUp(page, workspaceId);
    for (const [name, direction] of [['Up', 'asc'], ['Down', 'desc']]) {
      await page.request.post(`/api/pages/${id}/database/views`, { data: { name, config: { sorts: [{ fieldId: f.score, direction }] } } });
    }
    await page.request.post(`/api/pages/${id}/database/views`, { data: { name: 'By date', config: { sorts: [{ fieldId: f.due, direction: 'desc' }] } } });
    await page.goto(`/doc/${id}`);
    const tab = (name: string) => main(page).locator('.db-view-tab', { hasText: name });
    await tab('Up').click();
    await expect.poll(() => shownNames(page)).toEqual(['Two', 'One', 'Three']);
    await tab('Down').click();
    await expect.poll(() => shownNames(page)).toEqual(['One', 'Two', 'Three']);
    await tab('By date').click();
    await expect.poll(() => shownNames(page)).toEqual(['One', 'Two', 'Three']);
  });

  test('a date "is not" keeps rows with no date; a multi-select "contains" a whole choice; a relation by part of a name', async ({ alice: page, workspaceId }) => {
    const { id, f } = await setUp(page, workspaceId);
    const view = async (name: string, rules: unknown[]) =>
      page.request.post(`/api/pages/${id}/database/views`, { data: { name, config: { filters: { match: 'AND', rules } } } });
    await view('Not Christmas', [{ fieldId: f.due, operator: 'is_not', value: '2026-12-25' }]);
    await view('Has art', [{ fieldId: f.tags, operator: 'contains', value: 'Art' }]);
    await view('No art', [{ fieldId: f.tags, operator: 'not_contains', value: 'Art' }]);
    await view('In zones', [{ fieldId: f.place, operator: 'contains', value: 'zone' }]);
    // (Text that isn't one of its choices, as an older filter or one made through the API: by part)
    await view('Arty', [{ fieldId: f.tags, operator: 'contains', value: 'rt' }]);
    await page.goto(`/doc/${id}`);
    const tab = (name: string) => main(page).getByRole('button', { name, exact: true });
    await tab('Not Christmas').click();
    await expect.poll(() => shownNames(page)).toEqual(['Two', 'Three']);
    await tab('Has art').click();
    await expect.poll(() => shownNames(page)).toEqual(['Two']);
    await tab('No art').click();
    await expect.poll(() => shownNames(page)).toEqual(['One', 'Three']);
    await tab('In zones').click();
    await expect.poll(() => shownNames(page)).toEqual(['One']);
    await tab('Arty').click();
    await expect.poll(() => shownNames(page)).toEqual(['One', 'Two']);
  });
});
