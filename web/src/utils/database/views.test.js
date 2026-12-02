import { describe, it, expect } from 'vitest';
import { OPERATOR_LABELS, choicePlaces, compareChoices, dateSearchText, normalizeViewConfig, renamedGroupKeys, normalizeViewType, operatorNeedsValue, operatorsForFieldType, ruleHasValue, sortByType, toComparableDate, valueForOperator } from './views';

const sorted = (type, values) => [...values].sort((a, b) => sortByType(type, a, b));

describe('sortByType', () => {
  it('sorts numbers, dates and checkboxes by value', () => {
    expect(sorted('NUMBER', ['10', 2, '1'])).toEqual(['1', 2, '10']);
    expect(sorted('DATE', ['2026-03-01', '2025-12-31', '2026-01-15'])).toEqual(['2025-12-31', '2026-01-15', '2026-03-01']);
    expect(sorted('CHECKBOX', [true, false, true])).toEqual([false, true, true]);
  });

  it("sorts a select by its stored values in its choices' order, not their names; ones not a choice after, empty last", () => {
    const places = choicePlaces([{ value: 'High' }, { value: 'Medium' }, { value: 'Low' }]);
    const bySelect = (values) => [...values].sort((a, b) => compareChoices(places, a, b));
    expect(bySelect([['Low'], ['High'], [''], ['Medium'], ['Gone'], ['High']])).toEqual([['High'], ['High'], ['Medium'], ['Low'], ['Gone'], ['']]);
    // A multi-select by its first choice in that order (not the first added), then its next
    expect(bySelect([['Low'], ['Low', 'High'], ['Medium'], ['High', 'Medium'], []])).toEqual([['High', 'Medium'], ['Low', 'High'], ['Medium'], ['Low'], []]);
  });

  it("goes by a choice's value: a label like another's value, or a name differing only in case, doesn't move it", () => {
    const places = choicePlaces([{ value: 'A', label: 'Done' }, { value: 'Later' }, { value: 'Done' }, { value: 'high' }, { value: 'High' }]);
    expect([['Done'], ['Later'], ['A']].sort((a, b) => compareChoices(places, a, b))).toEqual([['A'], ['Later'], ['Done']]);
    expect(places.get('High')).toBe(4);
    // One not a choice after every choice, even when a choice is listed twice
    const repeated = choicePlaces(['a', 'a', 'b']);
    expect([['zz'], ['b'], ['a']].sort((x, y) => compareChoices(repeated, x, y))).toEqual([['a'], ['b'], ['zz']]);
    expect([['b'], ['Gone']].sort((x, y) => compareChoices(repeated, x, y))).toEqual([['b'], ['Gone']]);
  });

  it('sorts text ignoring case, using relation labels', () => {
    expect(sorted('TEXT', ['banana', 'Apple', 'cherry'])).toEqual(['Apple', 'banana', 'cherry']);
    expect(sorted('RELATION', [[{ id: '2', label: 'Zed' }], [{ id: '1', label: 'Amy' }]])).toEqual([
      [{ id: '1', label: 'Amy' }],
      [{ id: '2', label: 'Zed' }],
    ]);
  });

  it('puts empty values last', () => {
    expect(sorted('NUMBER', [null, 3, '', 1])).toEqual([1, 3, null, '']);
    expect(sorted('TEXT', ['', 'b', 'a'])).toEqual(['a', 'b', '']);
    expect(sorted('DATE', [null, '2026-01-01'])).toEqual(['2026-01-01', null]);
  });
});

describe('filters', () => {
  it('offers the operators that make sense for each field type', () => {
    expect(operatorsForFieldType('CHECKBOX')).toEqual(['is_checked', 'is_unchecked']);
    expect(operatorsForFieldType('NUMBER')).toContain('gte');
    expect(operatorsForFieldType('DATE')).toContain('on_or_before');
    expect(operatorsForFieldType('MULTI_SELECT')).toEqual(['contains', 'not_contains', 'is_empty', 'is_not_empty']);
    expect(operatorsForFieldType('TEXT')).toContain('contains');
  });

  it('knows which operators need a value', () => {
    expect(operatorNeedsValue('is')).toBe(true);
    expect(operatorNeedsValue('is_empty')).toBe(false);
    expect(operatorNeedsValue('is_checked')).toBe(false);
  });

  it('reads dates and timestamps for date filters', () => {
    expect(toComparableDate('2026-01-02')).toBe(Date.parse('2026-01-02'));
    expect(toComparableDate(1000)).toBe(1000);
    expect(toComparableDate('not a date')).toBeNull();
    expect(toComparableDate('')).toBeNull();
  });
});

describe('view settings', () => {
  it('accepts the known view types and falls back to a table', () => {
    expect(normalizeViewType(' board ')).toBe('BOARD');
    expect(normalizeViewType('calendar')).toBe('TABLE');
    expect(normalizeViewType(undefined)).toBe('TABLE');
  });

  it('cleans up stored view settings', () => {
    expect(
      normalizeViewConfig({
        filters: { match: 'OR', rules: [{ fieldId: 'f1', operator: 'is', value: 'x' }, { fieldId: 'f2' }, null] },
        sorts: [{ fieldId: 'f1', direction: 'desc' }, { fieldId: 'f2', direction: 'sideways' }, {}],
        hiddenFieldIds: ['f3', 4],
        groupFieldId: 'f1',
        hiddenGroups: ['Done', 3, '__none__'],
        collapsedGroups: 'Doing',
        cardColorFieldId: 'f4',
        cardColorStyle: 'tint',
        cardFieldIds: ['f2', 7],
        coverMaxItems: 0,
      }),
    ).toEqual({
      filters: { match: 'OR', rules: [{ fieldId: 'f1', operator: 'is', value: 'x' }] },
      sorts: [
        { fieldId: 'f1', direction: 'desc' },
        { fieldId: 'f2', direction: 'asc' },
      ],
      hiddenFieldIds: ['f3'],
      groupFieldId: 'f1',
      hiddenGroups: ['Done', '__none__'],
      collapsedGroups: [],
      cardColorFieldId: 'f4',
      cardColorStyle: 'tint',
      cardFieldId: null,
      cardFieldIds: ['f2'],
      coverMaxItems: null,
      showColors: false,
      openFieldId: null,
    });
  });

  it('gives empty defaults for missing settings', () => {
    expect(normalizeViewConfig(null)).toEqual({
      filters: { match: 'AND', rules: [] },
      sorts: [],
      hiddenFieldIds: [],
      groupFieldId: null,
      hiddenGroups: [],
      collapsedGroups: [],
      cardColorFieldId: null,
      cardColorStyle: 'stripe',
      cardFieldId: null,
      cardFieldIds: null,
      coverMaxItems: null,
      showColors: false,
      openFieldId: null,
    });
  });
});

describe('"is any of" and "is none of" for a select', () => {
  it('are offered for a select, after "is" and "is not"', () => {
    expect(operatorsForFieldType('SELECT')).toEqual(['is', 'is_not', 'is_any_of', 'is_none_of', 'is_empty', 'is_not_empty']);
    expect(OPERATOR_LABELS.is_any_of).toBe('is any of');
    expect(OPERATOR_LABELS.is_none_of).toBe('is none of');
  });

  it('keep the choice when the operator changes: one becomes a list of one, a list its first', () => {
    expect(valueForOperator('Doing', 'is_any_of')).toEqual(['Doing']);
    expect(valueForOperator(null, 'is_any_of')).toEqual([]);
    expect(valueForOperator(['Doing', 'Done'], 'is_none_of')).toEqual(['Doing', 'Done']);
    expect(valueForOperator(['Doing', 'Done'], 'is')).toBe('Doing');
    expect(valueForOperator([], 'is')).toBe(null);
    expect(valueForOperator('Doing', 'is_not')).toBe('Doing');
    // Nothing missing comes through as the word "null"
    expect(valueForOperator([null, 'Doing', undefined, ' '], 'is_any_of')).toEqual(['Doing']);
  });

  it('count as having a value once a choice is picked', () => {
    expect(ruleHasValue({ operator: 'is_any_of', value: ['Doing'] })).toBe(true);
    expect(ruleHasValue({ operator: 'is_any_of', value: [] })).toBe(false);
    expect(ruleHasValue({ operator: 'is_any_of', value: ['', ' '] })).toBe(false);
    expect(ruleHasValue({ operator: 'is', value: 'x' })).toBe(true);
    expect(ruleHasValue({ operator: 'is', value: '' })).toBe(false);
    expect(ruleHasValue({ operator: 'is_empty', value: null })).toBe(true);
  });
});

describe('dateSearchText', () => {
  it('has a date as stored and as the browser shows it, that day where you are', () => {
    const text = dateSearchText('2026-12-25');
    expect(text).toContain('2026-12-25');
    expect(text).toContain(new Date(2026, 11, 25).toLocaleDateString());
    expect(text).toContain(new Date(2026, 11, 25).toLocaleDateString(undefined, { dateStyle: 'medium' }));
    // (Not the day before, as midnight in London would be somewhere west of it)
    expect(text).not.toContain(new Date(2026, 11, 24).toLocaleDateString(undefined, { dateStyle: 'medium' }));
  });
  it('has the time too when asked, nothing for no date, and leaves what isn\'t a date as it is', () => {
    const at = '2026-03-04T10:30:00.000Z';
    expect(dateSearchText(at, { withTime: true })).toContain(new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }));
    expect(dateSearchText('')).toBe('');
    expect(dateSearchText(null)).toBe('');
    expect(dateSearchText('someday')).toBe('someday');
  });
});

describe('renamedGroupKeys', () => {
  it('has each group follow its renamed choice, two that become one kept once', () => {
    expect(renamedGroupKeys(['Done', '__none__'], new Map([['Done', 'Complete']]))).toEqual(['Complete', '__none__']);
    expect(renamedGroupKeys(['Done', 'Shipped'], new Map([['Shipped', 'Done']]))).toEqual(['Done']);
  });
  it('is null when nothing changes', () => {
    expect(renamedGroupKeys(['Done'], new Map([['Doing', 'Started']]))).toBeNull();
    expect(renamedGroupKeys([], new Map([['Done', 'Complete']]))).toBeNull();
    expect(renamedGroupKeys(undefined, new Map([['Done', 'Complete']]))).toBeNull();
    expect(renamedGroupKeys(['Done'], new Map())).toBeNull();
  });
});
