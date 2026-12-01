import { describe, it, expect } from 'vitest';
import { settleChoiceCell, settledOptionsDraft } from './choiceChange';
// The same examples the API's rules are checked against
import changes from '../../../../api/test/fixtures/column-changes.json';

const choices = (...values) => new Set(values);
const renames = (entries = []) => new Map(entries);

describe('settleChoiceCell', () => {
  it('matches the server (the shared examples)', () => {
    for (const c of changes.choiceChanges) {
      expect(JSON.parse(JSON.stringify(settleChoiceCell(c.type, c.raw, c.kept, new Set(c.allowed), new Map(c.renames ?? [])) ?? null)), c.name).toEqual(c.expected);
    }
  });

  it('a select follows its choice renamed', () => {
    expect(settleChoiceCell('SELECT', 'Open', undefined, choices('In progress', 'Done'), renames([['Open', 'In progress']]))).toEqual({ value: 'In progress', kept: undefined });
  });

  it('a select whose choice was removed keeps it aside, and gets it back if the choice comes back', () => {
    expect(settleChoiceCell('SELECT', 'Done', undefined, choices('Open'), renames())).toEqual({ value: undefined, kept: 'Done' });
    expect(settleChoiceCell('SELECT', undefined, 'Done', choices('Open', 'Done'), renames())).toEqual({ value: 'Done', kept: undefined });
    expect(settleChoiceCell('SELECT', 'Open', undefined, choices('Open'), renames())).toBeNull();
  });

  it('a multi-select renames, keeps aside and brings back each of its choices', () => {
    expect(settleChoiceCell('MULTI_SELECT', ['Red', 'Blue'], undefined, choices('Crimson'), renames([['Red', 'Crimson']]))).toEqual({ value: ['Crimson'], kept: ['Blue'] });
    expect(settleChoiceCell('MULTI_SELECT', ['Blue'], undefined, choices('Red'), renames())).toEqual({ value: undefined, kept: ['Blue'] });
    expect(settleChoiceCell('MULTI_SELECT', ['Red'], ['Blue'], choices('Red', 'Blue'), renames())).toEqual({ value: ['Red', 'Blue'], kept: undefined });
    expect(settleChoiceCell('MULTI_SELECT', ['Red'], undefined, choices('Red', 'Blue'), renames())).toBeNull();
  });
});

describe("what a column's options panel saves", () => {
  const draft = (...entries) => entries.map(([value, was = value, color = null]) => ({ value, was, color }));
  const saved = (entries) => {
    const { choices, renames } = settledOptionsDraft(entries);
    return { choices: choices.map((choice) => choice.value), renames: Object.fromEntries(renames) };
  };

  it('keeps a blanked choice as it was: only its × removes it', () => {
    expect(saved(draft(['', 'Open'], ['Closed']))).toEqual({ choices: ['Open', 'Closed'], renames: {} });
  });

  it('leaves out a new row left blank', () => {
    expect(saved([...draft(['Open']), { value: '  ', was: null, color: null }])).toEqual({ choices: ['Open'], renames: {} });
  });

  it('joins a choice renamed to another one (whatever the case) to it, cells and all', () => {
    expect(saved(draft(['Open'], ['open', 'Started']))).toEqual({ choices: ['Open'], renames: { Started: 'Open' } });
  });

  it("doesn't add a new choice named as one already there", () => {
    expect(saved([...draft(['Open']), { value: 'OPEN', was: null, color: '#fff' }])).toEqual({ choices: ['Open'], renames: {} });
  });

  it('renames each of two choices swapped, without mixing their cells', () => {
    expect(saved(draft(['Closed', 'Open'], ['Open', 'Closed']))).toEqual({ choices: ['Closed', 'Open'], renames: { Open: 'Closed', Closed: 'Open' } });
  });

  it("keeps a choice's colour", () => {
    expect(settledOptionsDraft(draft(['Open', 'Open', ' #22c55e '])).choices).toEqual([{ value: 'Open', color: '#22c55e' }]);
  });
});

describe("what a column's options panel says beside each choice", () => {
  const notes = (draft) => settledOptionsDraft(draft).notes;

  it('says the same as what saving does: a new row named as a blanked one is left out', () => {
    expect(notes([{ value: '', was: 'Open' }, { value: 'open', was: null }])).toEqual(['Kept as "Open": use × to remove it', 'Already a choice: "Open"']);
  });

  it("leaves apart choices that differ only in case when they're left as they were", () => {
    const saved = settledOptionsDraft([{ value: 'Open', was: 'Open' }, { value: 'open', was: 'open' }]);
    expect(saved.choices.map((choice) => choice.value)).toEqual(['Open', 'open']);
    expect(saved.renames.size).toBe(0);
    expect(saved.notes).toEqual(['', '']);
  });
});

describe('a choice renamed to the name of one left as it was', () => {
  it('joins it, saying so, and that one keeps its colour', () => {
    const saved = settledOptionsDraft([
      { value: 'B', was: 'A', color: '#ff0000' },
      { value: 'B', was: 'B', color: '#0000ff' },
    ]);
    expect(saved.choices).toEqual([{ value: 'B', color: '#0000ff' }]);
    expect(Object.fromEntries(saved.renames)).toEqual({ A: 'B' });
    expect(saved.notes).toEqual(['Joins "B", with its cells', '']);
  });

  it('a blanked one below a renamed one is still kept, and says so', () => {
    const saved = settledOptionsDraft([
      { value: 'B', was: 'A', color: null },
      { value: '', was: 'B', color: null },
    ]);
    expect(saved.choices.map((choice) => choice.value)).toEqual(['B']);
    expect(saved.notes).toEqual(['Joins "B", with its cells', 'Kept as "B": use × to remove it']);
  });
});
