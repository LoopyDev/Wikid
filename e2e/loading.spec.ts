import { expect, type Page } from '@playwright/test';
import { test, createPage, openPage, editor, unique, waitForSaved, waitForAllSaved } from './fixtures';

// How quickly pages and images appear: moving between pages, and images keeping their space.

const sidebarItem = (page: Page, title: string) =>
  page.getByRole('complementary').locator('.sidebar__item', { has: page.getByText(title, { exact: true }) });

/** A PNG of the given size, drawn by the browser. */
async function makePng(page: Page, width: number, height: number) {
  const dataUrl = await page.evaluate(({ width, height }) => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#4f46e5';
    ctx.fillRect(0, 0, width, height);
    return canvas.toDataURL('image/png');
  }, { width, height });
  return Buffer.from(dataUrl.split(',')[1], 'base64');
}

/**
 * Where the first placeholder line is, and the page title, measured together the moment the line
 * shows: it goes as soon as the page is in, which can be between two separate steps.
 */
async function placeholderLine(page: Page) {
  const handle = await page.waitForFunction(() => {
    const line = document.querySelector('.page-hold[data-stage="skeleton"] .page-hold__line');
    const title = document.querySelector('.page-title');
    if (!line || !title) return null;
    const box = line.getBoundingClientRect();
    return { x: box.x, width: box.width, titleX: title.getBoundingClientRect().x };
  });
  return (await handle.jsonValue()) as { x: number; width: number; titleX: number };
}

test.describe('loading', () => {
  test('moves between pages over one live connection, loading a page when the pointer rests on it', async ({ alice: page, workspaceId }) => {
    const firstTitle = unique('First');
    const secondTitle = unique('Second');
    const first = await createPage(page, workspaceId, { title: firstTitle });
    const second = await createPage(page, workspaceId, { title: secondTitle });
    await openPage(page, second);
    await editor(page).click();
    await page.keyboard.type('On the second page');
    await waitForSaved(page);

    const sockets: string[] = [];
    page.on('websocket', (ws) => sockets.push(ws.url()));
    const secondPageLoads: string[] = [];
    page.on('request', (req) => {
      if (new URL(req.url()).pathname === `/api/pages/${second}`) secondPageLoads.push(req.url());
    });
    await openPage(page, first);
    expect(sockets).toHaveLength(1);

    // Resting the pointer on a page starts loading it, and the click uses that
    await sidebarItem(page, secondTitle).hover();
    await expect.poll(() => secondPageLoads.length).toBe(1);
    await sidebarItem(page, secondTitle).click();
    await expect(editor(page)).toHaveText('On the second page');
    await page.waitForURL(`**/doc/${second}`);
    expect(secondPageLoads).toHaveLength(1);

    // Back and forth, on the same connection
    await sidebarItem(page, firstTitle).click();
    await page.waitForURL(`**/doc/${first}`);
    await sidebarItem(page, secondTitle).click();
    await expect(editor(page)).toHaveText('On the second page');
    expect(sockets).toHaveLength(1);
  });

  test('a page filled through the API opens with its content the first time, every time', async ({ alice: page, workspaceId }) => {
    // Its live document doesn't exist yet, so the editor fills it from the saved content. That once
    // lost the content now and then (about one page in five): a menu registering its own editor
    // plugin as it mounted made the editor redraw from the still-empty live document, and the empty
    // page was then saved. Several pages, as it depended on timing.
    const para = (text: string, id: number) => ({ type: 'paragraph', attrs: { id: `block-${id}` }, content: [{ type: 'text', text }] });
    const heading = { type: 'heading', attrs: { level: 2, id: 'block-2' }, content: [{ type: 'text', text: 'Agenda' }] };
    const ids: string[] = [];
    for (let i = 0; i < 15; i += 1) {
      const id = await createPage(page, workspaceId, { title: unique('Filled') });
      await page.request.patch(`/api/pages/${id}`, { data: { icon: '📝' } });
      // Saved twice, as an import or the MCP server might
      for (const last of ['Draft', `Final ${i}`]) {
        const content = { type: 'doc', content: [para('First line', 1), heading, para(last, 3)] };
        expect((await page.request.put(`/api/pages/${id}/content`, { data: { content } })).status()).toBe(200);
      }
      await page.goto(`/doc/${id}`);
      await expect(editor(page)).toContainText(`Final ${i}`);
      ids.push(id);
    }
    // And it was saved with its content, not empty
    await page.goto(`/doc/${ids[ids.length - 1]}`);
    await expect(editor(page)).toContainText('Final 14');
  });

  test('moving between pages never shows an empty page: the last one stays until the next is in', async ({ alice: page, workspaceId }) => {
    const pages: { id: string; title: string; text: string }[] = [];
    for (const label of ['First', 'Second']) {
      const title = unique(label);
      const id = await createPage(page, workspaceId, { title });
      await openPage(page, id);
      await editor(page).click();
      await page.keyboard.type(`${label} page text`);
      await waitForSaved(page);
      pages.push({ id, title, text: `${label} page text` });
    }
    // A delay, as on a real server, for requests and the live connection both (Chrome's own
    // throttling leaves the live connection alone, which is where a page's content comes from)
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 80, downloadThroughput: -1, uploadThroughput: -1 });
    await page.routeWebSocket(/\/collab/, (ws) => {
      const server = ws.connectToServer();
      ws.onMessage((message) => setTimeout(() => server.send(message), 100));
      server.onMessage((message) => setTimeout(() => ws.send(message), 100));
    });
    await page.reload();
    await expect(editor(page)).toHaveText(pages[1].text);

    for (const to of [pages[0], pages[1], pages[0]]) {
      // Note any frame where the page body shows neither the last page nor this one's content
      await page.evaluate((text) => {
        const blank: string[] = [];
        (window as any).__blank = blank;
        const started = performance.now();
        const tick = () => {
          if (!document.querySelector('.page-hold')) {
            const live = document.querySelector('.ProseMirror:not(.page-hold *)')?.textContent || '';
            const body = document.querySelector('.page-body-slot > .page-body');
            // Fading the new content in from nothing as the copy went left a blank moment too
            const faint = body && Number(getComputedStyle(body).opacity) < 0.9;
            if (!live.trim()) blank.push(`${Math.round(performance.now() - started)}ms: ${live ? 'other text' : 'empty'}`);
            else if (faint) blank.push(`${Math.round(performance.now() - started)}ms: faint`);
            else if (live !== text && performance.now() - started > 5) blank.push(`${Math.round(performance.now() - started)}ms: "${live}"`);
          }
          if (performance.now() - started < 1200) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }, to.text);
      await sidebarItem(page, to.title).click();
      await expect(editor(page)).toHaveText(to.text);
      await page.waitForTimeout(1300);
      // The page being left counts until the click lands; after that, only this one's text
      const blank: string[] = await page.evaluate(() => (window as any).__blank);
      expect(blank.filter((frame) => !frame.includes('"First page text"') && !frame.includes('"Second page text"'))).toEqual([]);
    }
  });

  test('a slow page fades the last one, then shows placeholder lines, then its content', async ({ alice: page, workspaceId }) => {
    // A full-width window: the page is centred there, and the placeholder lines once had no room
    await page.setViewportSize({ width: 1920, height: 1000 });
    const slowTitle = unique('Slow');
    const slow = await createPage(page, workspaceId, { title: slowTitle });
    await openPage(page, slow);
    await editor(page).click();
    await page.keyboard.type('Worth the wait');
    await waitForSaved(page);
    await openPage(page, await createPage(page, workspaceId));
    await page.route(/\/api\/pages\/[0-9a-f-]{36}(\?|$)/, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 900));
      await route.continue();
    });

    await page.evaluate(() => {
      const stages: string[] = [];
      const faint: number[] = [];
      (window as any).__stages = stages;
      (window as any).__faintAfter = faint;
      const tick = () => {
        const stage = (document.querySelector('.page-hold') as HTMLElement | null)?.dataset.stage || 'none';
        if (stages[stages.length - 1] !== stage) stages.push(stage);
        // Once the placeholder lines go, the content shows at once (a fade-in from nothing left a
        // blank moment)
        const body = document.querySelector('.page-body-slot > .page-body');
        if (stages.includes('skeleton') && stage === 'none' && body && Number(getComputedStyle(body).opacity) < 0.9) {
          faint.push(Number(getComputedStyle(body).opacity));
        }
        if (stages.length < 6 && faint.length < 50) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    await sidebarItem(page, slowTitle).click();
    // The new page's title is there straight away
    const title = page.getByRole('main').getByRole('textbox').first();
    await expect(title).toHaveValue(slowTitle);
    // The placeholder lines show, under the title
    const line = await placeholderLine(page);
    expect(line.width).toBeGreaterThan(200);
    expect(Math.abs(line.x - line.titleX)).toBeLessThan(24);
    await expect(editor(page)).toHaveText('Worth the wait');
    await expect(page.locator('.page-hold')).toHaveCount(0);
    // The last stage is noted on the next frame after the page shows
    await expect.poll(() => page.evaluate(() => (window as any).__stages)).toEqual(['none', 'hold', 'fade', 'skeleton', 'none']);
    expect(await page.evaluate(() => (window as any).__faintAfter)).toEqual([]);
  });

  // Another workspace of alice's, with a page, deleted after the test whatever happens in it
  const otherWorkspace = async (page: Page, text: string) => {
    const name = unique('Elsewhere');
    const id = ((await (await page.request.post('/api/workspaces', { data: { name } })).json()).workspace.id) as string;
    const there = await createPage(page, id, { title: unique('Over there') });
    await page.request.put(`/api/pages/${there}/content`, { data: { content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] } } });
    return { name, id, remove: () => page.request.delete(`/api/workspaces/${id}`) };
  };
  const switchTo = async (page: Page, name: string) => {
    await page.locator('.user-switch').click();
    await page.locator('.user-menu__workspace', { hasText: name }).click();
  };

  test("switching workspace holds the page, then placeholder lines, until the other one's page is in: never a blank page", async ({ alice: page, workspaceId }) => {
    const other = await otherWorkspace(page, 'Far side');
    try {
      await openPage(page, await createPage(page, workspaceId, { title: unique('Here') }));
      // The other workspace's pages are slow to come
      await page.route(new RegExp(`/api/pages\\?.*workspaceId=${other.id}`), async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 1200));
        await route.continue();
      });
      await page.evaluate(() => {
        const stages: string[] = [];
        let blank = 0;
        (window as any).__stages = stages;
        (window as any).__blank = () => blank;
        const tick = () => {
          const stage = (document.querySelector('.page-hold') as HTMLElement | null)?.dataset.stage || 'none';
          if (stages[stages.length - 1] !== stage) stages.push(stage);
          // Nothing where the page goes: no page, and nothing holding its place
          if (stage === 'none' && !document.querySelector('.page-body-slot > .page-body')) blank += 1;
          if (stages.length < 8) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      await switchTo(page, other.name);
      // Until its pages are in, this workspace is the one open (its name at the top)
      await expect(page.locator('.page-hold')).toHaveCount(1);
      await expect(page.locator('.user-switch .user-name')).not.toContainText(other.name);
      await expect(editor(page)).toHaveText('Far side');
      await expect(page.locator('.user-switch .user-name')).toContainText(other.name);
      await expect(page.locator('.page-hold')).toHaveCount(0);
      const stages: string[] = await page.evaluate(() => (window as any).__stages);
      expect(stages).toContain('hold');
      expect(stages).toContain('skeleton');
      expect(await page.evaluate(() => (window as any).__blank())).toBe(0);
    } finally {
      await other.remove();
    }
  });

  test('a slow switch can be called off by picking the workspace you are still in', async ({ alice: page, workspaceId }) => {
    const other = await otherWorkspace(page, 'Not wanted');
    try {
      const hereTitle = unique('Here');
      await openPage(page, await createPage(page, workspaceId, { title: hereTitle }));
      const hereName = (await page.locator('.user-switch .user-name').textContent())!.trim();
      await page.route(new RegExp(`/api/pages\\?.*workspaceId=${other.id}`), async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        await route.continue();
      });
      await switchTo(page, other.name);
      await expect(page.locator('.page-hold')).toHaveCount(1);
      await switchTo(page, hereName);
      await expect(page.locator('.page-hold')).toHaveCount(0);
      // ...and it stays here once the other workspace's pages come
      await page.waitForTimeout(2000);
      await expect(page.locator('.user-switch .user-name')).toContainText(hereName);
      await expect(page.getByRole('main').getByRole('textbox').first()).toHaveValue(hereTitle);
    } finally {
      await other.remove();
    }
  });

  test("a workspace whose pages can't be loaded leaves you where you were, saying so", async ({ alice: page, workspaceId }) => {
    const other = await otherWorkspace(page, 'Never seen');
    try {
      const hereTitle = unique('Here');
      await openPage(page, await createPage(page, workspaceId, { title: hereTitle }));
      await page.route(new RegExp(`/api/pages\\?.*workspaceId=${other.id}`), (route) => route.fulfill({ status: 500, json: { message: 'Something went wrong' } }));
      await switchTo(page, other.name);
      await expect(page.getByRole('alert')).toContainText('Something went wrong');
      await expect(page.locator('.page-hold')).toHaveCount(0);
      await expect(page.locator('.user-switch .user-name')).not.toContainText(other.name);
      await expect(page.getByRole('main').getByRole('textbox').first()).toHaveValue(hereTitle);
    } finally {
      await other.remove();
    }
  });

  test("a slow page's placeholder lines line up with its text, full width or not", async ({ alice: page, workspaceId }) => {
    await page.setViewportSize({ width: 1920, height: 1000 });
    const normalTitle = unique('Normal');
    const wideTitle = unique('Wide');
    const normal = await createPage(page, workspaceId, { title: normalTitle });
    const wide = await createPage(page, workspaceId, { title: wideTitle });
    // Full width is kept in the browser, per page
    await page.addInitScript((id) => localStorage.setItem(`wikid:page-full-width:${id}`, 'true'), wide);
    await openPage(page, normal);
    await page.route(/\/api\/pages\/[0-9a-f-]{36}(\?|$)/, async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 900));
      await route.continue();
    });
    const title = page.getByRole('main').getByRole('textbox').first();
    const lineFor = async (pageTitle: string) => {
      await sidebarItem(page, pageTitle).click();
      await expect(title).toHaveValue(pageTitle);
      const line = await placeholderLine(page);
      expect(Math.abs(line.x - line.titleX), 'lined up with the title').toBeLessThan(24);
      await expect(page.locator('.page-hold')).toHaveCount(0);
      return line.width;
    };
    // From a normal page to a full-width one: lines as long as its text
    expect(await lineFor(wideTitle)).toBeGreaterThan(1000);
    // And back: lines as long as a normal page's
    expect(await lineFor(normalTitle)).toBeLessThan(800);
  });

  test('a page with an icon keeps its title as you come back to it', async ({ alice: page, workspaceId }) => {
    // Its icon used to be written in before the server's copy arrived, which made the connection
    // report the page synced too early, and the title was added again on every visit
    const iconTitle = unique('With icon');
    const otherTitle = unique('Without');
    const withIcon = await createPage(page, workspaceId, { title: iconTitle });
    await page.request.patch(`/api/pages/${withIcon}`, { data: { icon: '🔥' } });
    const other = await createPage(page, workspaceId, { title: otherTitle });
    await openPage(page, other);
    const title = page.getByRole('main').getByRole('textbox').first();
    for (let visit = 0; visit < 3; visit += 1) {
      await sidebarItem(page, iconTitle).click();
      await page.waitForURL(`**/doc/${withIcon}`);
      await page.waitForTimeout(500);
      await expect(title).toHaveValue(iconTitle);
      await sidebarItem(page, otherTitle).click();
      await page.waitForURL(`**/doc/${other}`);
    }
  });

  test("coming back to a page shows its icon and content, never an empty page's hint, and doesn't add its content again", async ({ alice: page, workspaceId }) => {
    const iconTitle = unique('Icon page');
    const otherTitle = unique('Other page');
    const withIcon = await createPage(page, workspaceId, { title: iconTitle });
    await page.request.patch(`/api/pages/${withIcon}`, { data: { icon: '🔥' } });
    const other = await createPage(page, workspaceId, { title: otherTitle });
    await openPage(page, withIcon);
    await editor(page).click();
    await page.keyboard.type('First line');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Second line');
    await waitForSaved(page);
    await openPage(page, other);
    // A little delay, as on a real server, so there's a moment before the content arrives
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 80, downloadThroughput: -1, uploadThroughput: -1 });

    for (let visit = 0; visit < 3; visit += 1) {
      // Note what each frame shows while the page opens
      await page.evaluate((id) => {
        const seen = new Set<string>();
        (window as any).__seen = seen;
        const started = performance.now();
        const tick = () => {
          // Once the new page's editor is in (the one before can show for a frame as it leaves)
          if (!location.pathname.endsWith(id) || !document.querySelector('.ProseMirror:not(.page-hold *)')) {
            requestAnimationFrame(tick);
            return;
          }
          seen.add(`icon:${document.querySelector('.page-icon-main__icon')?.textContent?.trim()}`);
          const empty = document.querySelector('.ProseMirror:not(.page-hold *) .is-editor-empty');
          if (empty && getComputedStyle(empty, '::before').content.includes('/')) seen.add('hint');
          if (performance.now() - started < 1500) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }, withIcon);
      await sidebarItem(page, iconTitle).click();
      await expect(editor(page)).toHaveText('First lineSecond line');
      await page.waitForTimeout(1600);
      const seen = await page.evaluate(() => [...(window as any).__seen]);
      expect(seen.filter((s) => s.startsWith('icon:') && s !== 'icon:undefined')).toEqual(['icon:🔥']);
      expect(seen).not.toContain('hint');
      await expect(editor(page)).toHaveText('First lineSecond line');
      await sidebarItem(page, otherTitle).click();
      await page.waitForURL(`**/doc/${other}`);
    }
  });

  test('repairs a title doubled by that bug', async ({ alice: page, workspaceId }) => {
    const pageTitle = unique('Doubled');
    const id = await createPage(page, workspaceId, { title: pageTitle });
    await openPage(page, id);
    const title = page.getByRole('main').getByRole('textbox').first();
    await expect(title).toHaveValue(pageTitle);
    // The page stays open in another tab, as the bug left it: only the live title was doubled.
    // (Left by everyone, the page would be saved, doubled title and all, by the next periodic save.)
    const other = await page.context().newPage();
    await openPage(other, id);
    await expect(other.getByRole('main').getByRole('textbox').first()).toHaveValue(pageTitle);
    // Double the live title directly, as the bug did
    await page.evaluate((t) => {
      const { state } = (document.querySelector('.ProseMirror') as any).editor;
      const ySync = state.plugins.find((p: any) => p.key.startsWith('y-sync'));
      ySync.getState(state).doc.getText('title').insert(0, t);
    }, pageTitle);
    await expect(title).toHaveValue(pageTitle + pageTitle);
    await waitForAllSaved(page);
    await page.reload();
    await expect(title).toHaveValue(pageTitle);
    // Repaired for whoever else has it open too
    await expect(other.getByRole('main').getByRole('textbox').first()).toHaveValue(pageTitle);
    await other.close();
  });

  test('an image comes from the browser cache when its page is opened again', async ({ alice: page, workspaceId }) => {
    const pageId = await createPage(page, workspaceId, { title: unique('Cached image') });
    await openPage(page, pageId);
    const png = await makePng(page, 200, 100);
    await editor(page).click();
    await page.keyboard.type('/image');
    const chooser = page.waitForEvent('filechooser');
    await page.keyboard.press('Enter');
    await (await chooser).setFiles({ name: 'cached.png', mimeType: 'image/png', buffer: png });
    const img = editor(page).locator('.tiptap-image-resizable img');
    const shown = () => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth === 200 && el.currentSrc.includes('/api/uploads/'));
    await expect.poll(shown).toBe(true);
    await waitForSaved(page);

    // Watch where the image comes from as the page opens again. Chrome reports one from its
    // memory cache as served from the cache, and one from its disk cache with fromDiskCache.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Network.enable');
    const uploads = new Map<string, { cached: boolean }>();
    cdp.on('Network.requestWillBeSent', (e: any) => {
      if (e.request.url.includes('/api/uploads/')) uploads.set(e.requestId, { cached: false });
    });
    cdp.on('Network.requestServedFromCache', (e: any) => {
      const upload = uploads.get(e.requestId);
      if (upload) upload.cached = true;
    });
    cdp.on('Network.responseReceived', (e: any) => {
      const upload = uploads.get(e.requestId);
      if (upload && e.response.fromDiskCache) upload.cached = true;
    });
    await page.goto('/');
    await page.goto(`/doc/${pageId}`);
    await expect.poll(shown).toBe(true);
    const loads = [...uploads.values()];
    expect(loads.length).toBeGreaterThan(0);
    // None of them went to the server
    expect(loads.filter((load) => !load.cached)).toEqual([]);
  });

  test("keeps an uploaded image's space while it loads, and loads it lazily", async ({ alice: page, workspaceId }) => {
    const pageId = await createPage(page, workspaceId, { title: unique('Images') });
    await openPage(page, pageId);
    const png = await makePng(page, 320, 180);

    await editor(page).click();
    await page.keyboard.type('/image');
    const chooser = page.waitForEvent('filechooser');
    await page.keyboard.press('Enter');
    await (await chooser).setFiles({ name: 'wide.png', mimeType: 'image/png', buffer: png });

    const img = editor(page).locator('.tiptap-image-resizable img');
    await expect(img).toHaveAttribute('width', '320');
    await expect(img).toHaveAttribute('height', '180');
    await expect(img).toHaveAttribute('loading', 'lazy');
    const attrs = await page.evaluate(() => {
      const doc = (document.querySelector('.ProseMirror') as any).editor.getJSON();
      return doc.content.find((n: any) => n.type === 'image')?.attrs;
    });
    expect(attrs).toMatchObject({ naturalWidth: 320, naturalHeight: 180 });

    // After a reload, before the image has arrived, its space is already there
    await waitForSaved(page);
    await page.route('**/api/uploads/**', () => {}); // never answers
    await page.reload();
    const box = await editor(page).locator('.tiptap-image-resizable').boundingBox();
    expect(Math.round(box!.width)).toBe(320);
    expect(Math.round(box!.height)).toBeGreaterThanOrEqual(180);
  });
});
