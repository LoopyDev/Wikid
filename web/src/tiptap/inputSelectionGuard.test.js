import { describe, it, expect } from 'vitest';
import { Schema } from 'prosemirror-model';
import { EditorState, TextSelection } from 'prosemirror-state';
import { createInputSelectionGuardExtension, insertedTextAt } from './inputSelectionGuard';

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'inline*' },
    text: { group: 'inline' },
  },
});
const p = (text) => schema.nodes.paragraph.create(null, text ? [schema.text(text)] : []);

// The guard's plugin, with its "just typed" and "just clicked" times as the editor keeps them
const guardPlugin = () => {
  const refs = { lastTextInputAt: { value: Date.now() }, lastTextInputInfo: { value: null }, lastPointerDownAt: { value: 0 } };
  const extension = createInputSelectionGuardExtension(refs);
  return { plugin: extension.config.addProseMirrorPlugins.call({})[0], refs };
};

// "" then "alpha": the empty line's inside is 1, alpha's 3 to 8
const start = (cursor) => {
  const { plugin, refs } = guardPlugin();
  const state = EditorState.create({ doc: schema.nodes.doc.create(null, [p(''), p('alpha')]), plugins: [plugin] });
  return { state: state.apply(state.tr.setSelection(TextSelection.create(state.doc, cursor))), refs };
};

describe('the cursor guard while typing', () => {
  it('puts the cursor back in the line typed in, when it ends up elsewhere', () => {
    const { state, refs } = start(3);
    refs.lastTextInputAt.value = Date.now();
    // "x" goes in at the start of alpha, but the cursor lands in the line above
    const tr = state.tr.insertText('x', 3).setMeta('uiEvent', 'input');
    tr.setSelection(TextSelection.create(tr.doc, 1));
    const next = state.applyTransaction(tr).state;
    expect(next.doc.child(1).textContent).toBe('xalpha');
    expect(next.selection.from).toBe(4);
  });

  it('leaves the cursor where the text went, when that is another line (the browser moved it first)', () => {
    const { state, refs } = start(3);
    refs.lastTextInputAt.value = Date.now();
    // The editor still has the cursor in alpha, but "n" went in the line above, where the cursor is
    const tr = state.tr.insertText('n', 1).setMeta('uiEvent', 'input');
    tr.setSelection(TextSelection.create(tr.doc, 2));
    const next = state.applyTransaction(tr).state;
    expect(next.doc.child(0).textContent).toBe('n');
    expect(next.selection.from).toBe(2);
  });
});

describe('the cursor guard, typing in a line the browser moved to', () => {
  it('keeps to that line: the cursor ending up elsewhere again is put back there', () => {
    const { state, refs } = start(3);
    refs.lastTextInputAt.value = Date.now();
    // "n" went in the line above (the browser had moved there), but the cursor ended up in alpha
    const tr = state.tr.insertText('n', 1).setMeta('uiEvent', 'input');
    tr.setSelection(TextSelection.create(tr.doc, 4));
    const next = state.applyTransaction(tr).state;
    expect(next.selection.from).toBe(2);
  });
});

describe('insertedTextAt', () => {
  it('is where the text went, in the document before the change', () => {
    const state = EditorState.create({ doc: schema.nodes.doc.create(null, [p(''), p('alpha')]) });
    expect(insertedTextAt(state.tr.insertText('n', 1))).toBe(1);
    expect(insertedTextAt(state.tr.delete(3, 4).insertText('z', 5))).toBe(6);
    expect(insertedTextAt(state.tr.split(3))).toBeNull();
    expect(insertedTextAt(state.tr.delete(3, 4))).toBeNull();
  });
});
