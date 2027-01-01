// Fails if a package that must be installed once is installed twice: in two node_modules folders in
// the lockfile, whatever their versions (two folders load as two modules even at one version).
// Two copies of prosemirror-model, say, and documents made by one can't be used by the other
// ("looks like multiple versions of prosemirror-model were loaded"): the server's live documents
// stop saving, and dozens of tests fail without saying why. Two Vues split reactivity, so stores
// and node views stop updating. Dependabot leaves it so when it bumps a workspace's own copy and not
// the shared one. The fix is usually `npm dedupe`. (It reads package-lock.json, not node_modules:
// after pulling, `npm ci` makes what's installed match.)
import { readFileSync } from 'node:fs';

const MUST_BE_ONE = [
  /^prosemirror-/,
  /^@tiptap\//,
  /^yjs$/,
  /^y-protocols$/,
  /^y-prosemirror$/,
  /^lib0$/,
  /^vue$/,
  /^@vue\/(runtime-core|runtime-dom|reactivity|shared)$/,
  /^pinia$/,
];

const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'));
if (!lock.packages || typeof lock.packages !== 'object') {
  console.error('package-lock.json has no "packages" section (an old or broken lockfile): nothing to check.');
  process.exit(1);
}

const copies = new Map();
for (const [path, entry] of Object.entries(lock.packages)) {
  const at = path.lastIndexOf('node_modules/');
  if (at < 0 || !entry.version || entry.link) continue;
  const name = path.slice(at + 'node_modules/'.length);
  if (!MUST_BE_ONE.some((pattern) => pattern.test(name))) continue;
  if (!copies.has(name)) copies.set(name, []);
  copies.get(name).push(`${entry.version} (${path})`);
}
if (!copies.size) {
  console.error('None of the packages this checks are in package-lock.json: is it the right file?');
  process.exit(1);
}

const twice = [...copies].filter(([, found]) => found.length > 1);
if (twice.length) {
  for (const [name, found] of twice) console.error(`${name} is installed more than once: ${found.join(', ')}`);
  console.error('These must be one copy each. Try `npm dedupe`, then check package-lock.json again.');
  process.exit(1);
}
console.log(`One copy each of ${copies.size} editor, live-editing and Vue packages.`);
