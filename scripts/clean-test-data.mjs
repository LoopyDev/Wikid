// Deletes what the API and browser tests leave on the stack they run against: workspaces they made,
// and the users they made (with those users' personal workspaces). The test suites run it when they
// finish, for what was made since they started. Run it yourself to clear out what's built up:
//
//   node scripts/clean-test-data.mjs --all      (everything the tests ever left)
//   node scripts/clean-test-data.mjs            (the last hour's)
//   add --dry-run to see what would go, deleting nothing
//
// Against http://localhost:8088/api, or WIKID_API_URL; as the admin (admin@wikid.local, password
// "wikid", or WIKID_ADMIN_EMAIL and WIKID_ADMIN_PASSWORD). Only a stack on this machine, unless
// WIKID_CLEAN_ANY_HOST=1: it deletes as the admin, so never by accident against a real server.
//
// What tests make carries the time it was made: their unique() (api/test/helpers.ts,
// e2e/fixtures.ts) ends a name with a space, Date.now() in base 36 and a few random characters
// ("E2E workspace mwv232qqtcl6"), and their users' addresses end the same way after a hyphen
// ("user-mx2b58oa@example.com"). Something counts as the tests' only when that time matches when it
// was actually made (to within a minute): a real workspace whose last word happens to read as a
// time ("Product marketing") was made at some other moment, and so were the placeholder users the
// server makes itself (their addresses end in random hex). Personal workspaces are left alone.
// Don't run the API and browser tests against the same stack at the same time: one suite finishing
// would take the other's.

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0']);

// Whether `token` (the end of a name or an address) holds the time `createdAt` was made
const madeWhen = (token, createdAt) => {
  if (!token || !createdAt) return false;
  const madeAt = Number.parseInt(token.slice(0, 8), 36);
  return Math.abs(madeAt - new Date(createdAt).getTime()) <= 60_000;
};
const isTestWorkspace = (ws) => {
  if (!ws || ws.personalOwnerId) return false;
  const match = / ([0-9a-z]{8,12})$/.exec(ws.name || '');
  return !!match && madeWhen(match[1], ws.createdAt);
};
const isTestUser = (user) => {
  const match = /-([0-9a-z]{8,12})@example\.com$/i.exec(user?.email || '');
  return !!match && madeWhen(match[1].toLowerCase(), user.createdAt);
};

/**
 * Deletes the tests' workspaces and users made at or after `since` (a Date; all of them if null).
 * Returns how many of each went. Problems are reported, not thrown: a clean-up shouldn't fail a run.
 */
export async function cleanTestData({
  apiUrl = process.env.WIKID_API_URL || 'http://localhost:8088/api',
  email = process.env.WIKID_ADMIN_EMAIL || 'admin@wikid.local',
  password = process.env.WIKID_ADMIN_PASSWORD || 'wikid',
  since = null,
  dryRun = false,
  log = console.log,
} = {}) {
  const none = { workspaces: 0, users: 0 };
  const base = apiUrl.replace(/\/$/, '');
  let host = '';
  try {
    host = new URL(base).hostname;
  } catch {
    log(`Test clean-up: ${base} isn't an address, so nothing was cleared.`);
    return none;
  }
  if (!LOCAL_HOSTS.has(host) && process.env.WIKID_CLEAN_ANY_HOST !== '1') {
    log(`Test clean-up: ${host} isn't this machine, so nothing was cleared (WIKID_CLEAN_ANY_HOST=1 allows it).`);
    return none;
  }
  try {
    const login = await fetch(`${base}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    if (login.status !== 201) {
      log(`Test clean-up: signing in as the admin failed (${login.status}), so nothing was cleared.`);
      return none;
    }
    const cookie = (login.headers.getSetCookie?.() ?? []).map((c) => c.split(';')[0]).join('; ');
    // (The admin's calls act as the admin, over every workspace and user, only when they say so)
    const asAdmin = (path) => `${path}${path.includes('?') ? '&' : '?'}adminId=x`;
    const call = (method, path) => fetch(`${base}${asAdmin(path)}`, { method, headers: { Cookie: cookie } });
    const list = async (path) => {
      const res = await call('GET', path);
      const body = res.ok ? await res.json() : null;
      return Array.isArray(body) ? body : [];
    };
    // (A little before `since`: the server's clock and this one can differ slightly)
    const madeInTime = (at) => !since || new Date(at).getTime() >= since.getTime() - 5_000;

    // Deletes each, five at a time; how many went, and the first refusal's reason
    const deleteAll = async (ids, pathFor) => {
      let gone = 0;
      let refusal = '';
      if (dryRun) return { gone, refusal };
      const queue = [...ids];
      const worker = async () => {
        while (queue.length) {
          const res = await call('DELETE', pathFor(queue.shift()));
          if (res.ok) gone += 1;
          else if (!refusal) refusal = `${res.status} ${(await res.text()).slice(0, 200)}`;
        }
      };
      await Promise.all(Array.from({ length: 5 }, worker));
      return { gone, refusal };
    };

    // Workspaces first: a user who's the only owner of one can't be deleted
    const workspaceIds = (await list('/workspaces'))
      .map((entry) => entry.workspace)
      .filter((ws) => isTestWorkspace(ws) && madeInTime(ws.createdAt))
      .map((ws) => ws.id);
    const workspaces = await deleteAll(workspaceIds, (id) => `/workspaces/${id}`);
    const userIds = (await list('/admin/users')).filter((user) => isTestUser(user) && madeInTime(user.createdAt)).map((user) => user.id);
    const users = await deleteAll(userIds, (id) => `/admin/users/${id}`);

    if (dryRun) {
      log(`Test clean-up (dry run): would delete ${workspaceIds.length} test workspaces and ${userIds.length} test users.`);
    } else if (workspaceIds.length || userIds.length) {
      log(`Test clean-up: deleted ${workspaces.gone} of ${workspaceIds.length} test workspaces and ${users.gone} of ${userIds.length} test users.`);
      for (const refusal of [workspaces.refusal, users.refusal].filter(Boolean)) log(`Test clean-up: one was refused: ${refusal}`);
    }
    return { workspaces: workspaces.gone, users: users.gone, found: { workspaces: workspaceIds.length, users: userIds.length } };
  } catch (err) {
    log(`Test clean-up: stopped (${err?.message || err}); what was left stays.`);
    return none;
  }
}

// Run directly (known by its path, and no top-level await: the browser tests' loader allows
// neither import.meta nor that)
if (/clean-test-data\.mjs$/.test(process.argv[1] || '')) {
  const all = process.argv.includes('--all');
  const dryRun = process.argv.includes('--dry-run');
  const since = all ? null : new Date(Date.now() - 60 * 60 * 1000);
  cleanTestData({ since, dryRun }).then((result) => {
    if (!dryRun && !result.found?.workspaces && !result.found?.users) console.log('Test clean-up: nothing to delete.');
  });
}
