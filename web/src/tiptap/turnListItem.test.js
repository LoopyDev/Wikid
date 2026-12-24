import { describe, it, expect } from 'vitest';
import { getSchema } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import { EditorState } from 'prosemirror-state';
import { createBlockIdExtension } from './blockIds';
import { turnListItem } from './turnListItem';

const schema = getSchema([StarterKit, TaskList, TaskItem.configure({ nested: true }), createBlockIdExtension({ isCollabEnabled: () => false })]);
const p = (text) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const li = (text, sub, attrs) => ({ type: 'listItem', attrs, content: sub ? [p(text), sub] : [p(text)] });
const todo = (text, checked = false) => ({ type: 'taskItem', attrs: { checked }, content: [p(text)] });
const bullets = (...items) => ({ type: 'bulletList', content: items });

const stateOf = (...content) => EditorState.create({ doc: schema.nodeFromJSON({ type: 'doc', content }) });

// The page as an indented outline: each block's type, and a line's text
const outline = (doc) => {
  const lines = [];
  const walk = (node, depth) => node.forEach((child) => {
    lines.push(`${'  '.repeat(depth)}${child.type.name}${child.isTextblock ? `: ${child.textContent}` : ''}`);
    if (!child.isTextblock) walk(child, depth + 1);
  });
  walk(doc, 0);
  return lines;
};

// Where the item whose own line reads `text` is
const itemAt = (doc, text) => {
  let found = null;
  doc.descendants((node, pos) => {
    if (found != null) return false;
    if ((node.type.name === 'listItem' || node.type.name === 'taskItem') && node.firstChild?.textContent === text) found = pos;
    return true;
  });
  return found;
};

const turn = (state, text, kind) => {
  const tr = state.tr;
  expect(turnListItem(tr, itemAt(state.doc, text), kind)).toBe(true);
  return tr;
};

describe('turning one list item into something else', () => {
  it('turns just that item, splitting its list round it', () => {
    const tr = turn(stateOf(bullets(li('A'), li('B'), li('C'))), 'B', 'taskList');
    expect(outline(tr.doc)).toEqual([
      'bulletList', '  listItem', '    paragraph: A',
      'taskList', '  taskItem', '    paragraph: B',
      'bulletList', '  listItem', '    paragraph: C',
    ]);
    expect(tr.selection.$from.parent.textContent).toBe('B');
  });

  it('into another list, its sub-items turn with it (they are highlighted with it), nesting kept', () => {
    const tr = turn(stateOf(bullets(li('A'), li('B', bullets(li('B1', bullets(li('B1a'))))), li('C'))), 'B', 'taskList');
    expect(outline(tr.doc)).toEqual([
      'bulletList', '  listItem', '    paragraph: A',
      'taskList', '  taskItem', '    paragraph: B',
      '    taskList', '      taskItem', '        paragraph: B1',
      '        taskList', '          taskItem', '            paragraph: B1a',
      'bulletList', '  listItem', '    paragraph: C',
    ]);
  });

  it('a sub-item stays under the item it is in, and the sub-items after it stay sub-items', () => {
    const tr = turn(stateOf(bullets(li('A'), li('B', bullets(li('B1'), li('B2'), li('B3'))), li('C'))), 'B2', 'paragraph');
    expect(outline(tr.doc)).toEqual([
      'bulletList',
      '  listItem', '    paragraph: A',
      '  listItem', '    paragraph: B',
      '    bulletList', '      listItem', '        paragraph: B1',
      '    paragraph: B2',
      '    bulletList', '      listItem', '        paragraph: B3',
      '  listItem', '    paragraph: C',
    ]);
  });

  it('into text, only its own line turns; its sub-items stay a list just below it', () => {
    const tr = turn(stateOf(bullets(li('A'), li('B', bullets(li('B1'))), li('C'))), 'B', 'heading2');
    expect(outline(tr.doc)).toEqual([
      'bulletList', '  listItem', '    paragraph: A',
      'heading: B',
      'bulletList', '  listItem', '    paragraph: B1',
      'bulletList', '  listItem', '    paragraph: C',
    ]);
    expect(tr.doc.child(1).attrs.level).toBe(2);
  });

  it('a to-do into a bullet; the to-dos left keep their ticks', () => {
    const state = stateOf({ type: 'taskList', content: [todo('T1', true), todo('T2', true)] });
    const tr = turn(state, 'T2', 'bulletList');
    expect(outline(tr.doc)).toEqual(['taskList', '  taskItem', '    paragraph: T1', 'bulletList', '  listItem', '    paragraph: T2']);
    expect(tr.doc.child(0).child(0).attrs.checked).toBe(true);
  });

  it('keeps the item and its line their ids (links to them still work); the split-off list gets a new one', () => {
    const doc = { type: 'bulletList', attrs: { id: 'list' }, content: [li('A'), li('B', null, { id: 'item-b' }), li('C')] };
    const tr = turn(stateOf(doc), 'B', 'orderedList');
    expect(tr.doc.child(0).attrs.id).toBe('list');
    expect(tr.doc.child(1).child(0).attrs.id).toBe('item-b');
    expect(tr.doc.child(2).attrs.id).toBeNull();
  });

  it('the list keeps its id and synced source on the part that stays in its place; pieces split off get neither', () => {
    const list = (...items) => ({ type: 'bulletList', attrs: { id: 'list', syncedFrom: 'source' }, content: items });
    const ids = (doc) => doc.content.content.map((node) => [node.attrs.id ?? null, node.attrs.syncedFrom ?? null]);
    // The first item: the rest of the list stays in place
    expect(ids(turn(stateOf(list(li('A'), li('B'))), 'A', 'paragraph').doc)).toEqual([[null, null], ['list', 'source']]);
    expect(ids(turn(stateOf(list(li('A'), li('B'))), 'A', 'taskList').doc)).toEqual([[null, null], ['list', 'source']]);
    // A middle one: the items before it
    expect(ids(turn(stateOf(list(li('A'), li('B'), li('C'))), 'B', 'taskList').doc)).toEqual([['list', 'source'], [null, null], [null, null]]);
    // The only one: what it turns into, if a list
    expect(ids(turn(stateOf(list(li('A'))), 'A', 'taskList').doc)).toEqual([['list', 'source']]);
  });

  it('a numbered list split in two numbers on after the item taken out', () => {
    const tr = turn(stateOf({ type: 'orderedList', attrs: { start: 4 }, content: [li('A'), li('B'), li('C')] }), 'B', 'paragraph');
    expect(tr.doc.child(0).attrs.start).toBe(4);
    expect(tr.doc.child(2).attrs.start).toBe(6);
  });

  it('into a code block or a quote, the line goes in it', () => {
    expect(outline(turn(stateOf(bullets(li('A'), li('B'))), 'B', 'codeBlock').doc)).toEqual(['bulletList', '  listItem', '    paragraph: A', 'codeBlock: B']);
    const tr = turn(stateOf(bullets(li('A'))), 'A', 'blockquote');
    expect(outline(tr.doc)).toEqual(['blockquote', '  paragraph: A']);
    expect(tr.selection.$from.parent.textContent).toBe('A');
  });

  it('does nothing where there is no item', () => {
    const state = stateOf(p('Just text'));
    expect(turnListItem(state.tr, 0, 'bulletList')).toBe(false);
  });
});
