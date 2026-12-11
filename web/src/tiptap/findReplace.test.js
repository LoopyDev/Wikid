import { describe, it, expect } from 'vitest';
import { Schema } from 'prosemirror-model';
import { EditorState } from 'prosemirror-state';
import { history, undo } from 'prosemirror-history';
import { clearFind, findMatches, findNext, findPlugin, findState, replaceAll, replaceCurrent, setFind } from './findReplace';

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'inline*' },
    toggleHeading: { group: 'block', content: 'paragraph block*', attrs: { collapsed: { default: false } } },
    callout: { group: 'block', content: 'block+', attrs: { syncedFrom: { default: null } } },
    mention: { group: 'inline', inline: true, atom: true },
    text: { group: 'inline' },
  },
  marks: { bold: {}, link: { attrs: { href: {} }, inclusive: false } },
});
const n = schema.nodes;
const p = (...content) => n.paragraph.create(null, content.map((c) => (typeof c === 'string' ? schema.text(c) : c)));
const text = (doc) => doc.content.content.map((block) => block.textContent);

// A stand-in for the editor's view: enough for the find commands
const viewOf = (doc, { editable = true, isSyncedLocked = null } = {}) => {
  const view = {
    state: EditorState.create({ doc, plugins: [history(), findPlugin({ isSyncedLocked })] }),
    editable,
    dom: { querySelector: () => null },
    dispatch: (tr) => {
      view.state = view.state.apply(tr);
    },
  };
  return view;
};

describe('findMatches', () => {
  it('finds every match, ignoring case unless asked, across formatting but not across a mention', () => {
    const doc = n.doc.create(null, [
      p('Cat and cat', schema.text('CAT', [schema.marks.bold.create()])),
      p('ca', n.mention.create(), 't'),
    ]);
    const matches = findMatches(doc, 'cat');
    expect(matches.map(({ from, to }) => doc.textBetween(from, to))).toEqual(['Cat', 'cat', 'CAT']);
    expect(findMatches(doc, 'cat', { caseSensitive: true }).map(({ from, to }) => doc.textBetween(from, to))).toEqual(['cat']);
    // Across bold and plain: "catCAT" holds one starting in plain text
    expect(findMatches(doc, 'tca')).toHaveLength(1);
    expect(findMatches(doc, '')).toEqual([]);
  });

  it('takes the words as they are, not as a pattern', () => {
    const doc = n.doc.create(null, [p('a.b axb (x) [y]*')]);
    expect(findMatches(doc, 'a.b')).toHaveLength(1);
    expect(findMatches(doc, '(x)')).toHaveLength(1);
    expect(findMatches(doc, '[y]*')).toHaveLength(1);
  });
});

describe('find and replace', () => {
  it('goes through the matches from the cursor, round to the start', () => {
    const view = viewOf(n.doc.create(null, [p('one two one'), p('one')]));
    setFind(view, { query: 'one' });
    expect(findState(view.state).matches).toHaveLength(3);
    expect(findState(view.state).index).toBe(0);
    findNext(view);
    findNext(view);
    expect(findState(view.state).index).toBe(2);
    findNext(view);
    expect(findState(view.state).index).toBe(0);
    findNext(view, -1);
    expect(findState(view.state).index).toBe(2);
  });

  it('replaces the match you are on, then is on the next; replace all is one undo', () => {
    const view = viewOf(n.doc.create(null, [p('one two one'), p('one')]));
    setFind(view, { query: 'one' });
    findNext(view);
    replaceCurrent(view, '1');
    expect(text(view.state.doc)).toEqual(['one two 1', 'one']);
    expect(findState(view.state).matches).toHaveLength(2);
    expect(findState(view.state).index).toBe(1);

    expect(replaceAll(view, 'uno')).toBe(2);
    expect(text(view.state.doc)).toEqual(['uno two 1', 'uno']);
    expect(findState(view.state).matches).toHaveLength(0);
    undo(view.state, view.dispatch);
    expect(text(view.state.doc)).toEqual(['one two 1', 'one']);
  });

  it('keeps the first letter’s formatting, and can replace with nothing', () => {
    const view = viewOf(n.doc.create(null, [p(schema.text('bold', [schema.marks.bold.create()]), ' plain')]));
    setFind(view, { query: 'bold' });
    replaceCurrent(view, 'strong');
    const first = view.state.doc.firstChild.firstChild;
    expect(first.text).toBe('strong');
    expect(first.marks.map((mark) => mark.type.name)).toEqual(['bold']);
    setFind(view, { query: ' plain' });
    replaceCurrent(view, '');
    expect(text(view.state.doc)).toEqual(['strong']);
  });

  it('follows changes to the page, and stops when cleared', () => {
    const view = viewOf(n.doc.create(null, [p('a cat')]));
    setFind(view, { query: 'cat' });
    view.dispatch(view.state.tr.insertText(' and a cat', view.state.doc.content.size - 1));
    expect(findState(view.state).matches).toHaveLength(2);
    clearFind(view);
    expect(findState(view.state).matches).toHaveLength(0);
    expect(findState(view.state).decorations.find()).toHaveLength(0);
  });

  it('opens a collapsed toggle to show a match inside it, not as a step to undo', () => {
    const toggle = n.toggleHeading.create({ collapsed: true }, [p('Heading'), p('hidden cat')]);
    const view = viewOf(n.doc.create(null, [p('cat'), toggle]));
    setFind(view, { query: 'cat' });
    expect(view.state.doc.child(1).attrs.collapsed).toBe(true);
    findNext(view);
    expect(view.state.doc.child(1).attrs.collapsed).toBe(false);
  });

  it("doesn't replace on a page you can only read", () => {
    const view = viewOf(n.doc.create(null, [p('cat')]), { editable: false });
    setFind(view, { query: 'cat' });
    replaceCurrent(view, 'dog');
    expect(replaceAll(view, 'dog')).toBe(0);
    expect(text(view.state.doc)).toEqual(['cat']);
  });

  it('keeps a link on what replaces its words, and not the marks waiting at the cursor', () => {
    const link = schema.marks.link.create({ href: '/doc/1' });
    const view = viewOf(n.doc.create(null, [p('See ', schema.text('Docs', [link])), p('x and x')]));
    setFind(view, { query: 'Docs' });
    replaceCurrent(view, 'Guide');
    const linked = view.state.doc.firstChild.lastChild;
    expect(linked.text).toBe('Guide');
    expect(linked.marks.map((mark) => mark.type.name)).toEqual(['link']);

    // Bold switched on at an empty cursor before replacing: not put on what replaces
    view.dispatch(view.state.tr.setStoredMarks([schema.marks.bold.create()]));
    setFind(view, { query: 'x' });
    replaceAll(view, 'y');
    view.state.doc.child(1).forEach((node) => expect(node.marks).toEqual([]));
    expect(text(view.state.doc)[1]).toBe('y and y');
  });

  it("leaves a locked synced copy as it is, and doesn't count it", () => {
    const copy = n.callout.create({ syncedFrom: 'src' }, [p('cat in a copy')]);
    const view = viewOf(n.doc.create(null, [p('cat'), copy]), { isSyncedLocked: (id) => id === 'src' });
    setFind(view, { query: 'cat' });
    expect(replaceAll(view, 'dog')).toBe(1);
    expect(text(view.state.doc)).toEqual(['dog', 'cat in a copy']);
    // Replacing one there moves on, changing nothing
    setFind(view, { query: 'cat' });
    expect(replaceCurrent(view, 'dog')).toBe(false);
    expect(text(view.state.doc)).toEqual(['dog', 'cat in a copy']);
  });

  it("typing the words doesn't open toggles; going to a match does", () => {
    const toggle = n.toggleHeading.create({ collapsed: true }, [p('Heading'), p('hidden cat')]);
    const view = viewOf(n.doc.create(null, [toggle]));
    setFind(view, { query: 'cat' });
    expect(findState(view.state).matches).toHaveLength(1);
    expect(view.state.doc.firstChild.attrs.collapsed).toBe(true);
    findNext(view);
    expect(view.state.doc.firstChild.attrs.collapsed).toBe(false);
  });

  it('after each change, the matches are those a fresh look would find', () => {
    const view = viewOf(n.doc.create(null, [p('cat one'), p('two cat'), p('three')]));
    setFind(view, { query: 'cat' });
    const same = () => expect(findState(view.state).matches).toEqual(findMatches(view.state.doc, 'cat'));
    // Typing a new match, breaking one, joining lines, deleting a line
    view.dispatch(view.state.tr.insertText(' cat', view.state.doc.content.size - 1));
    same();
    view.dispatch(view.state.tr.insertText('X', 3));
    same();
    view.dispatch(view.state.tr.delete(3, 4));
    same();
    const second = view.state.doc.firstChild.nodeSize;
    view.dispatch(view.state.tr.join(second));
    same();
    view.dispatch(view.state.tr.delete(0, view.state.doc.firstChild.nodeSize));
    same();
    expect(findState(view.state).matches.length).toBeGreaterThan(0);
  });
});
