import { test as base, expect, request, type Browser, type BrowserContext, type Page } from '@playwright/test';

// Where the app is (as the config has it), for requests made outside a page
const BASE_URL = process.env.WIKID_BASE_URL || 'http://localhost:8088';

// Demo users seeded by the Docker stack (password "wikid"), all owners of the demo workspace.
export const USERS = {
  admin: { email: 'admin@wikid.local', name: 'System Admin' },
  alice: { email: 'alice@wikid.local', name: 'Alice' },
  bob: { email: 'bob@wikid.local', name: 'Bob' },
} as const;
export const DEMO_PASSWORD = 'wikid';

/** A title that won't clash with earlier runs against the same stack. */
// (Its ending, the time in base 36 and a few random letters, is how scripts/clean-test-data.mjs
// knows what the tests made: change one, change the other)
export const unique = (prefix: string) => `${prefix} ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** Logs a browser context in through the API, the way the login form does. */
export async function signIn(context: BrowserContext, email: string) {
  const res = await context.request.post('/api/auth/login', { data: { email, password: DEMO_PASSWORD } });
  expect(res.status(), `login as ${email}`).toBe(201);
  const { user } = await res.json();
  // The web app remembers who is logged in here, next to the session cookie.
  await context.addInitScript((u) => {
    window.localStorage.setItem('wikid:user', JSON.stringify(u));
  }, { id: user.id, name: user.displayName });
}

/**
 * Makes someone a member of a workspace, as an owner (`owner`'s session) would: invited, then the
 * invitation accepted, signed in as them through the API alone (no browser of theirs needed).
 */
export async function addMember(owner: Page, workspaceId: string, email: string, role = 'EDITOR') {
  const invited = await owner.request.post(`/api/workspaces/${workspaceId}/members`, { data: { email, role } });
  expect(invited.status(), `invite ${email}`).toBe(201);
  const them = await request.newContext({ baseURL: BASE_URL });
  try {
    expect((await them.post('/api/auth/login', { data: { email, password: DEMO_PASSWORD } })).status(), `login as ${email}`).toBe(201);
    const accepted = await them.post(`/api/invitations/${(await invited.json()).invitation.id}/accept`);
    expect(accepted.status(), `${email} accepts`).toBe(201);
  } finally {
    await them.dispose();
  }
}

/** Creates a page through the API and returns its id. */
export async function createPage(page: Page, workspaceId: string, data: Record<string, unknown> = {}) {
  const res = await page.request.post('/api/pages', {
    data: { workspaceId, title: unique('Page'), kind: 'DOC', setupStatus: 'COMPLETE', ...data },
  });
  expect(res.status()).toBe(201);
  return (await res.json()).id as string;
}

/**
 * Ends the undo step being gathered: what's changed so far is one change to undo, and the next is
 * a step of its own (Yjs puts changes within half a second of each other in one step).
 */
export const endUndoStep = (page: Page) =>
  page.evaluate(() => {
    const { state } = (document.querySelector('.ProseMirror') as any).editor.view;
    state.plugins.find((p: any) => p.key.startsWith('y-undo$')).getState(state).undoManager.stopCapturing();
  });

/** Opens a page and waits until its editor is connected and ready to type in. */
export async function openPage(page: Page, id: string) {
  await page.goto(`/doc/${id}`);
  await expect(page.locator('.ProseMirror')).toBeVisible();
  await page.waitForFunction(() => {
    const el = document.querySelector('.ProseMirror') as any;
    return !!el?.editor && el.getAttribute('contenteditable') === 'true';
  });
  // Until the live-editing connection has brought the stored content (the editor says so)
  await expect(page.locator('.tiptap-wrapper:not(.page-hold *)').first()).toHaveAttribute('data-content', 'in');
}

// Not the still copy of the last page, shown for a moment while moving between pages
export const editor = (page: Page) => page.locator('.ProseMirror:not(.page-hold *)');

/** The editor content as a compact outline: one entry per block, with its text. */
export async function outline(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    // (The live editor, not a still copy of the page left while another opens)
    const doc = (document.querySelector('.ProseMirror:not(.page-hold *)') as any).editor.getJSON();
    const text = (n: any): string => (n.text ?? '') + (n.content || []).map(text).join('');
    const walk = (n: any, depth = 0): string[] => {
      const label = ['paragraph', 'heading', 'codeBlock'].includes(n.type)
        ? `${n.type}${n.attrs?.level ? n.attrs.level : ''}: ${text(n)}`
        : n.type;
      const children = ['paragraph', 'heading', 'codeBlock'].includes(n.type) ? [] : (n.content || []).flatMap((c: any) => walk(c, depth + 1));
      return [`${'  '.repeat(depth)}${label}`, ...children];
    };
    return (doc.content || []).flatMap((n: any) => walk(n)).filter((l: string) => l.trim() !== 'paragraph:');
  });
}

/** The text of each top-level block. */
export async function blockTexts(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const doc = (document.querySelector('.ProseMirror:not(.page-hold *)') as any).editor.getJSON();
    const text = (n: any): string => (n.text ?? '') + (n.content || []).map(text).join('');
    return (doc.content || []).map(text);
  });
}

/** Pastes plain text into the editor, like pasting from a text editor. */
export async function pastePlainText(page: Page, text: string) {
  await page.evaluate((t) => {
    const data = new DataTransfer();
    data.setData('text/plain', t);
    document.querySelector('.ProseMirror')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);
}

/**
 * Until everything changed in this window has reached the server, and stays so a moment (one write
 * can follow another's answer): no write request unanswered, no live-document change unconfirmed,
 * no database view or page title save waiting its turn (the app counts these on
 * <html data-pending-writes>). Other saves held back by a timer (the side pane's page, a row's page
 * over the main one, a row's properties) count only once their request is sent.
 */
export async function waitForAllSaved(page: Page) {
  const pending = () => page.locator('html').getAttribute('data-pending-writes');
  await expect.poll(async () => {
    if ((await pending()) !== '0') return false;
    await page.waitForTimeout(150);
    return (await pending()) === '0';
  }).toBe(true);
}

/** Waits until the header says the page is saved, and everything has reached the server. */
export async function waitForSaved(page: Page) {
  await expect(page.getByRole('main').getByText('Saved', { exact: true })).toBeVisible();
  await waitForAllSaved(page);
}

/**
 * Puts the cursor at a position in the page's editor, focused there and then, and waits until it
 * has focus. Tiptap's own focus() waits a frame, and a key pressed meanwhile is lost.
 */
export async function focusEditorAt(page: Page, pos: number) {
  await page.evaluate((at) => {
    const ed = (document.querySelector('.ProseMirror:not(.page-hold *)') as any).editor;
    ed.commands.setTextSelection(at);
    ed.view.focus();
  }, pos);
  await expect(editor(page)).toBeFocused();
}

/**
 * Puts the cursor at the start or end of a top-level block and waits until the editor has
 * registered it. Typing in the same instant as the click can beat the editor's own update.
 */
export async function placeCursor(page: Page, index: number, where: 'start' | 'end') {
  await editor(page).locator(':scope > *').nth(index).click();
  await page.keyboard.press(where === 'start' ? 'Home' : 'End');
  const isThere = () =>
    page.waitForFunction(({ index, where }) => {
      const { doc, selection } = (document.querySelector('.ProseMirror:not(.page-hold *)') as any).editor.state;
      let pos = 0;
      for (let i = 0; i < index; i += 1) pos += doc.child(i).nodeSize;
      const target = where === 'start' ? pos + 1 : pos + doc.child(index).nodeSize - 1;
      return selection.empty && selection.from === target;
    }, { index, where }, { timeout: 3000 });
  // The key can be lost while the click is still settling (seen in CI): then the editor puts it there
  if (await isThere().then(() => true, () => false)) return;
  const target = await page.evaluate(({ index, where }) => {
    const { doc } = (document.querySelector('.ProseMirror:not(.page-hold *)') as any).editor.state;
    let pos = 0;
    for (let i = 0; i < index; i += 1) pos += doc.child(i).nodeSize;
    return where === 'start' ? pos + 1 : pos + doc.child(index).nodeSize - 1;
  }, { index, where });
  await focusEditorAt(page, target);
  await isThere();
}

type Fixtures = { alice: Page; bob: Page; workspaceId: string };

/**
 * `alice` and `bob` are pages in separate browser sessions, logged in as those users.
 * `workspaceId` is a fresh workspace owned by Alice, with Bob as an editor; it's deleted afterwards.
 */
export const test = base.extend<Fixtures>({
  workspaceId: async ({ alice }, use) => {
    const created = await alice.request.post('/api/workspaces', { data: { name: unique('E2E workspace') } });
    expect(created.status()).toBe(201);
    const id = (await created.json()).workspace.id as string;
    await addMember(alice, id, USERS.bob.email, 'EDITOR');
    await use(id);
    await alice.request.delete(`/api/workspaces/${id}`);
  },
  alice: async ({ browser }, use) => {
    await usePageAs(browser, USERS.alice.email, use);
  },
  bob: async ({ browser }, use) => {
    await usePageAs(browser, USERS.bob.email, use);
  },
});

/**
 * Animations and transitions over at once: a test then needn't wait for a menu to fade in or a panel
 * to slide, and nothing is caught halfway. (Vue's transitions see no duration and finish straight away.)
 */
export async function withoutAnimations(context: BrowserContext) {
  await context.addInitScript(() => {
    const add = () => {
      const style = document.createElement('style');
      style.dataset.e2e = 'no-animations';
      style.textContent = '*, *::before, *::after { transition: none !important; animation: none !important; scroll-behavior: auto !important; }';
      document.head.appendChild(style);
    };
    if (document.head) add();
    else document.addEventListener('DOMContentLoaded', add, { once: true });
  });
}

/**
 * A logged-in page for the test. Afterwards, fails the test if the app hit a coding error (an
 * undefined name or a call on undefined), even one Vue caught and only logged: those can quietly
 * break a feature while the page still looks fine.
 */
async function usePageAs(browser: Browser, email: string, use: (page: Page) => Promise<void>) {
  const context = await browser.newContext();
  await signIn(context, email);
  await withoutAnimations(context);
  const page = await context.newPage();
  const errors: string[] = [];
  const isCodingError = (text: string) => /\b(ReferenceError|TypeError|SyntaxError)\b/.test(text);
  page.on('pageerror', (err) => isCodingError(`${err.name}: ${err.message}`) && errors.push(`${err.name}: ${err.message}`));
  page.on('console', (msg) => msg.type() === 'error' && isCodingError(msg.text()) && errors.push(msg.text()));
  await use(page);
  await context.close();
  expect(errors, `JavaScript errors in ${email}'s browser`).toEqual([]);
}

export { expect };

/**
 * A small picture for tests to put on a page (240×120), given as a data: address so it needs no file
 * of the app's; `tag` makes each one's address its own.
 */
export const testImage = (tag = '') =>
  'data:image/svg+xml,' +
  encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="240" height="120"><rect width="240" height="120" fill="#4a90a4"/><!--${tag}--></svg>`);
