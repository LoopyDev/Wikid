import { Extension } from '@tiptap/core';
import { Plugin, PluginKey, TextSelection } from 'prosemirror-state';
import { Decoration, DecorationSet } from 'prosemirror-view';
import { syncedReferenceIdAt } from './syncedBlocks';

// Find and replace in a page (FindBar.vue, opened with Ctrl/⌘+F): every match is marked, the one
// you're on more strongly. Matches are found within a line of text (a paragraph, heading, cell…),
// across bold, links and the like, but not across a page mention or an image in the line. What's put
// in has the first matched letter's formatting (a link stays a link); "Replace all" is one undo step.
// A locked synced copy isn't changed (it follows its original).

export const findKey = new PluginKey('find-replace');

// What stands for an inline node that isn't text (a mention, a hard break): never matched
const OTHER = '￼';
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const patternFor = (query, caseSensitive) => new RegExp(escapeRegExp(query), caseSensitive ? 'gu' : 'giu');

// The matches in one line of text (a textblock at `pos`)
const matchesInBlock = (node, pos, pattern, into) => {
  let text = '';
  node.forEach((child) => {
    text += child.isText ? child.text : OTHER.repeat(child.nodeSize);
  });
  for (const match of text.matchAll(pattern)) {
    if (!match[0] || match[0].includes(OTHER)) continue;
    into.push({ from: pos + 1 + match.index, to: pos + 1 + match.index + match[0].length });
  }
  return into;
};

/** Every match of `query` in `doc`: [{ from, to }], in order. */
export const findMatches = (doc, query, { caseSensitive = false } = {}) => {
  if (!query) return [];
  const pattern = patternFor(query, caseSensitive);
  const matches = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    matchesInBlock(node, pos, pattern, matches);
    return false;
  });
  return matches;
};

// The matches after a change to the page: the old ones moved along, and only the lines the change
// touched looked through again (typing with the bar open on a long page went through all of it)
const matchesAfter = (tr, prev, doc) => {
  const changed = [];
  tr.mapping.maps.forEach((map, i) => {
    map.forEach((_oldStart, _oldEnd, newStart, newEnd) => {
      const rest = tr.mapping.slice(i + 1);
      changed.push([rest.map(newStart, -1), rest.map(newEnd, 1)]);
    });
  });
  const size = doc.content.size;
  if (changed.reduce((total, [a, b]) => total + (b - a), 0) > size / 2) return findMatches(doc, prev.query, prev);
  // The lines touched, by where they start
  const blocks = new Map();
  for (const [a, b] of changed) {
    doc.nodesBetween(Math.max(0, a - 1), Math.min(size, b + 1), (node, pos) => {
      if (!node.isTextblock) return true;
      blocks.set(pos, node);
      return false;
    });
  }
  const inTouched = (match) => [...blocks].some(([pos, node]) => match.from > pos && match.to < pos + node.nodeSize);
  const kept = [];
  for (const match of prev.matches) {
    const from = tr.mapping.mapResult(match.from, 1);
    const to = tr.mapping.mapResult(match.to, -1);
    if (from.deleted || to.deleted || to.pos - from.pos !== match.to - match.from) continue;
    const moved = { from: from.pos, to: to.pos };
    if (!inTouched(moved)) kept.push(moved);
  }
  const pattern = patternFor(prev.query, prev.caseSensitive);
  blocks.forEach((node, pos) => matchesInBlock(node, pos, pattern, kept));
  return kept.sort((x, y) => x.from - y.from);
};

const emptyState = { query: '', caseSensitive: false, matches: [], index: -1 };

// The match to be on: the first at or after `pos` (the last one's place, or the cursor), else the first
const nearestIndex = (matches, pos) => {
  if (!matches.length) return -1;
  const at = matches.findIndex((match) => match.to > pos);
  return at === -1 ? 0 : at;
};

const decorationsFor = (doc, { matches, index }) =>
  matches.length
    ? DecorationSet.create(
        doc,
        matches.map((match, i) => Decoration.inline(match.from, match.to, { class: i === index ? 'find-match find-match--current' : 'find-match' })),
      )
    : DecorationSet.empty;

/** `isSyncedLocked(sourceId)`: a synced copy that can't be changed here (left as it is). */
export const findPlugin = ({ isSyncedLocked = null } = {}) =>
  new Plugin({
    key: findKey,
    isLocked: (doc, pos) => {
      const id = typeof isSyncedLocked === 'function' ? syncedReferenceIdAt(doc.resolve(pos)) : null;
      return !!id && !!isSyncedLocked(id);
    },
    state: {
      init: () => ({ ...emptyState, decorations: DecorationSet.empty }),
      apply(tr, prev, _old, state) {
        const meta = tr.getMeta(findKey);
        // (Nothing to do on each keystroke while nothing's being looked for)
        if (!meta && (!tr.docChanged || !prev.query)) return prev;
        const { from: _from, ...settings } = meta || {};
        let next = { ...prev, ...settings };
        if (!next.query) return { ...emptyState, decorations: DecorationSet.empty };
        const newSearch = meta?.query !== undefined || meta?.caseSensitive !== undefined;
        if (tr.docChanged || newSearch) {
          const matches = newSearch ? findMatches(state.doc, next.query, next) : matchesAfter(tr, prev, state.doc);
          // Stay on the same match, or the next one along when it's gone (replaced, say)
          const was = prev.matches[prev.index];
          const from = meta?.from ?? (was ? tr.mapping.map(was.from, -1) : state.selection.from);
          next = { ...next, matches, index: meta?.index ?? nearestIndex(matches, from) };
        }
        if (next.index >= next.matches.length) next.index = next.matches.length ? 0 : -1;
        return { ...next, decorations: decorationsFor(state.doc, next) };
      },
    },
    props: {
      decorations: (state) => findKey.getState(state)?.decorations,
    },
  });

export const findState = (state) => findKey.getState(state) || emptyState;

const isLocked = (state, pos) => !!findKey.get(state)?.spec.isLocked?.(state.doc, pos);

// A collapsed toggle around a match opens, so the match can be seen (when the page can be changed)
const openTogglesAround = (tr, pos) => {
  const $pos = tr.doc.resolve(pos);
  for (let depth = $pos.depth; depth > 0; depth -= 1) {
    const node = $pos.node(depth);
    if (node.type.name === 'toggleHeading' && node.attrs.collapsed && $pos.index(depth) > 0) {
      tr.setNodeMarkup($pos.before(depth), null, { ...node.attrs, collapsed: false });
    }
  }
  return tr;
};

const scrollToCurrent = (view) => {
  (globalThis.requestAnimationFrame || setTimeout)(() => {
    view.dom.querySelector('.find-match--current')?.scrollIntoView({ block: 'center', inline: 'nearest' });
  });
};

// On to match `index`. Gone to on purpose (Enter, the arrows), a collapsed toggle it's in opens;
// not while the words are being typed, which would open toggle after toggle for everyone.
const show = (view, index, { reveal = false } = {}) => {
  const { matches } = findState(view.state);
  const tr = view.state.tr.setMeta(findKey, { index });
  if (reveal && view.editable && matches[index]) openTogglesAround(tr, matches[index].from);
  // (Opening a toggle isn't something to undo)
  tr.setMeta('addToHistory', false);
  view.dispatch(tr);
  scrollToCurrent(view);
};

/** Look for `query` (from the cursor on). */
export const setFind = (view, { query, caseSensitive }) => {
  const current = findState(view.state);
  view.dispatch(
    view.state.tr.setMeta(findKey, {
      query: query ?? current.query,
      caseSensitive: caseSensitive ?? current.caseSensitive,
      // From the match you're on, or the cursor: typing more stays there, rather than jumping on
      from: current.matches[current.index]?.from ?? view.state.selection.from,
      index: undefined,
    }),
  );
  if (findState(view.state).matches.length) show(view, findState(view.state).index);
};

export const findNext = (view, step = 1) => {
  const { matches, index } = findState(view.state);
  if (!matches.length) return;
  show(view, (index + step + matches.length) % matches.length, { reveal: true });
};

// Puts `replacement` in for a match, with the match's first letter's formatting (not the marks
// waiting at the cursor, and a link kept though links don't stretch to text typed at their end)
const replaceIn = (tr, match, replacement) => {
  if (!replacement) return tr.delete(match.from, match.to);
  const marks = tr.doc.nodeAt(match.from)?.marks ?? [];
  return tr.replaceWith(match.from, match.to, tr.doc.type.schema.text(replacement, marks));
};

/** Replaces the match you're on and goes to the next. Whether it was replaced. */
export const replaceCurrent = (view, replacement) => {
  const { matches, index } = findState(view.state);
  const match = matches[index];
  if (!match || !view.editable) return false;
  if (isLocked(view.state, match.from)) {
    findNext(view);
    return false;
  }
  const tr = replaceIn(view.state.tr, match, replacement);
  // On to the next match after what was put in
  tr.setMeta(findKey, { from: match.from + replacement.length });
  view.dispatch(tr);
  if (findState(view.state).matches.length) show(view, findState(view.state).index, { reveal: true });
  return true;
};

/** Replaces every match (but those in locked synced copies), as one step to undo. How many. */
export const replaceAll = (view, replacement) => {
  const { matches } = findState(view.state);
  if (!matches.length || !view.editable) return 0;
  const tr = view.state.tr;
  let count = 0;
  // From the end, so the earlier ones' places stay put
  for (const match of [...matches].reverse()) {
    if (isLocked(view.state, match.from)) continue;
    replaceIn(tr, match, replacement);
    count += 1;
  }
  if (count) view.dispatch(tr);
  return count;
};

/** Stops finding; with `select`, the match you were on is chosen in the page. */
export const clearFind = (view, { select = false } = {}) => {
  const { matches, index } = findState(view.state);
  const match = matches[index];
  const tr = view.state.tr.setMeta(findKey, { query: '' });
  if (select && match) tr.setSelection(TextSelection.create(tr.doc, match.from, match.to));
  view.dispatch(tr);
};

export const FindReplace = Extension.create({
  name: 'findReplace',
  addOptions: () => ({ isSyncedLocked: null }),
  addProseMirrorPlugins() {
    return [findPlugin({ isSyncedLocked: this.options.isSyncedLocked })];
  },
});
