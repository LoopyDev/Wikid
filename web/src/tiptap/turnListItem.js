import { Fragment } from 'prosemirror-model';
import { TextSelection } from 'prosemirror-state';
import { SYNCED_FROM_ATTR } from './editorShared';

// Turn into, from one list item's handle: that item changes, where it is, and nothing else does.
// The handle's highlight takes in the item's sub-items, so into another kind of list they turn with
// it (nesting kept); into text, only its own line can (a sub-list of headings means nothing), and its
// sub-items stay a list just below. The list is split round the item. A sub-item stays in the item
// it's under (as text, it stays indented there; before, it went out to the page's edge, and took the
// items after it out a level too).

export const LIST_ITEM_FOR = { bulletList: 'listItem', orderedList: 'listItem', taskList: 'taskItem' };
export const LIST_ITEM_TYPES = new Set(Object.values(LIST_ITEM_FOR));
const isList = (node) => node.type.name in LIST_ITEM_FOR;
export const isListItem = (node) => LIST_ITEM_TYPES.has(node.type.name);
// A piece split off a list: a block of its own (a new id), not a synced copy (two copies of one
// source on a page would each make the source theirs)
const SPLIT_OFF = { id: null, [SYNCED_FROM_ATTR]: null };

// The attributes `type` has, from `node` (its id too: the same block, so links to it still work)
const attrsFor = (node, type, overrides = {}) => {
  const attrs = {};
  Object.keys(type.spec.attrs || {}).forEach((name) => {
    if (name in node.attrs) attrs[name] = node.attrs[name];
  });
  return { ...attrs, ...overrides };
};

const turnItem = (item, kind, schema) => {
  const type = schema.nodes[LIST_ITEM_FOR[kind]];
  const content = [];
  item.forEach((child) => content.push(isList(child) ? turnList(child, kind, schema) : child));
  return type.create(attrsFor(item, type), content);
};

const turnList = (list, kind, schema) => {
  const type = schema.nodes[kind];
  const items = [];
  list.forEach((item) => items.push(turnItem(item, kind, schema)));
  return type.create(attrsFor(list, type), items);
};

// An item's own line as a block of `kind`; null if it isn't one
const lineAs = (line, kind, schema) => {
  const { nodes } = schema;
  if (kind === 'paragraph') return nodes.paragraph.create(attrsFor(line, nodes.paragraph), line.content);
  if (kind.startsWith('heading')) return nodes.heading.create(attrsFor(line, nodes.heading, { level: Number(kind.slice(-1)) }), line.content);
  if (kind === 'codeBlock') return nodes.codeBlock.create(attrsFor(line, nodes.codeBlock), line.textContent ? schema.text(line.textContent) : null);
  if (kind === 'blockquote') return nodes.blockquote.create(null, nodes.paragraph.create(attrsFor(line, nodes.paragraph), line.content));
  return null;
};

/**
 * Turns the list item at `itemPos` into `kind` (paragraph, heading1-6, codeBlock, blockquote, or a
 * list type), splitting its list round it, with the cursor at the start of its text. False (and
 * nothing done) if there's no item there or the result wouldn't fit where it is.
 */
export function turnListItem(tr, itemPos, kind) {
  const { doc } = tr;
  const { schema } = doc.type;
  const item = doc.nodeAt(itemPos);
  if (!item || !isListItem(item)) return false;
  const $item = doc.resolve(itemPos);
  const list = $item.parent;
  if (!isList(list)) return false;
  const listPos = $item.before();
  const index = $item.index();
  const before = [];
  const after = [];
  list.forEach((child, _offset, i) => {
    if (i < index) before.push(child);
    if (i > index) after.push(child);
  });

  // The list keeps its id and synced source on the part that stays in its place: the items before
  // this one, or else the ones after it, or else (this was its only item) what it turns into
  const keeper = before.length ? 'before' : after.length ? 'after' : 'turned';
  const turned = [];
  if (kind in LIST_ITEM_FOR) {
    const type = schema.nodes[kind];
    turned.push(type.create(attrsFor(list, type, keeper === 'turned' ? {} : SPLIT_OFF), turnItem(item, kind, schema)));
  } else {
    const line = item.firstChild;
    const block = line?.isTextblock ? lineAs(line, kind, schema) : null;
    if (!block) return false;
    turned.push(block);
    item.forEach((child, _offset, i) => {
      if (i > 0) turned.push(child);
    });
  }

  const pieces = [];
  if (before.length) pieces.push(list.type.create(list.attrs, before));
  pieces.push(...turned);
  if (after.length) {
    const attrs = { ...list.attrs, ...(keeper === 'after' ? {} : SPLIT_OFF) };
    // Numbered on from the items before it (it started again at 1)
    if (list.type.name === 'orderedList') attrs.start = (list.attrs.start ?? 1) + index + 1;
    pieces.push(list.type.create(attrs, after));
  }
  const replacement = Fragment.from(pieces);
  const $list = doc.resolve(listPos);
  if (!$list.parent.canReplace($list.index(), $list.index() + 1, replacement)) return false;

  tr.replaceWith(listPos, listPos + list.nodeSize, replacement);
  // Into the turned line's text: past the list and item round it, or the quote
  const start = listPos + (before.length ? pieces[0].nodeSize : 0);
  const depth = kind in LIST_ITEM_FOR ? 3 : kind === 'blockquote' ? 2 : 1;
  tr.setSelection(TextSelection.create(tr.doc, start + depth));
  return true;
}
