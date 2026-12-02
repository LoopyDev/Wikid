import { formatDateTime, parseDate } from '../date-format';
import { stringifyValue } from './cellValues';

// Database views: view types, sorting, filter operators and view settings.

export const compareNullable = (a, b, compare) => {
  const aEmpty = a === null || a === undefined || a === '';
  const bEmpty = b === null || b === undefined || b === '';
  if (aEmpty && bEmpty) return 0;
  if (aEmpty) return 1;
  if (bEmpty) return -1;
  return compare(a, b);
};

/** A select's choices' places, by value (the first, if two share one): built once a column. */
export const choicePlaces = (choices) => {
  const places = new Map();
  (choices || []).forEach((choice, index) => {
    const value = String(choice?.value ?? choice ?? '');
    if (value && !places.has(value)) places.set(value, index);
  });
  return places;
};

/**
 * Compares two select or multi-select cells, by their values as stored, in their choices' order as
 * listed rather than by name: a multi-select by its first choice in that order, then its next. A
 * value that isn't a choice comes after them all, by name; an empty cell last.
 */
export const compareChoices = (places, aValues, bValues) => {
  const ranked = (values) =>
    (values || [])
      .map((value) => String(value ?? '').trim())
      .filter(Boolean)
      .map((value) => [places.get(value) ?? Infinity, value.toLowerCase()])
      .sort((x, y) => x[0] - y[0] || x[1].localeCompare(y[1]));
  const a = ranked(aValues);
  const b = ranked(bValues);
  return compareNullable(a.length ? a : null, b.length ? b : null, (x, y) => {
    for (let index = 0; index < Math.min(x.length, y.length); index += 1) {
      const diff = x[index][0] - y[index][0] || x[index][1].localeCompare(y[index][1]);
      if (diff) return diff;
    }
    return x.length - y.length;
  });
};

export const sortByType = (type, aRaw, bRaw) => {
  if (type === 'NUMBER') {
    const aNum = aRaw === null || aRaw === undefined || aRaw === '' ? null : Number(aRaw);
    const bNum = bRaw === null || bRaw === undefined || bRaw === '' ? null : Number(bRaw);
    return compareNullable(aNum, bNum, (a, b) => a - b);
  }
  if (type === 'DATE') {
    const aTime = aRaw ? new Date(aRaw).getTime() : null;
    const bTime = bRaw ? new Date(bRaw).getTime() : null;
    return compareNullable(aTime, bTime, (a, b) => a - b);
  }
  if (type === 'CHECKBOX') {
    const aBool = aRaw ? 1 : 0;
    const bBool = bRaw ? 1 : 0;
    return compareNullable(aBool, bBool, (a, b) => a - b);
  }
  const aText = stringifyValue(aRaw).toLowerCase();
  const bText = stringifyValue(bRaw).toLowerCase();
  return compareNullable(aText, bText, (a, b) => a.localeCompare(b));
};

// Parse a value into a comparable timestamp for DATE filters.
export const toComparableDate = (value) => {
  if (value == null || value === '') return null;
  const ts = typeof value === 'number' ? value : Date.parse(value);
  return Number.isNaN(ts) ? null : ts;
};

// A date as search finds it: as stored (2026-12-25) and as it's shown (25/12/2026 and 25 Dec 2026,
// in the browser's own order), so what's typed from the screen finds it. A date alone (YYYY-MM-DD)
// is that day where you are, not midnight in London; with a time (last edited), as its cell shows it
// (formatDateTime). Worked out once a value: search goes through every date cell on each keystroke.
let dateFormats = null;
const dateSearchCache = new Map();
export const dateSearchText = (value, { withTime = false } = {}) => {
  if (value == null || value === '') return '';
  const raw = String(value);
  const key = `${withTime ? 't' : 'd'}${raw}`;
  const cached = dateSearchCache.get(key);
  if (cached !== undefined) return cached;
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  const date = day ? new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])) : parseDate(raw);
  let text = raw;
  if (date) {
    dateFormats ??= [
      new Intl.DateTimeFormat(undefined),
      new Intl.DateTimeFormat(undefined, { day: '2-digit', month: '2-digit', year: 'numeric' }),
      new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }),
      new Intl.DateTimeFormat(undefined, { dateStyle: 'long' }),
    ];
    const shown = dateFormats.map((format) => format.format(date));
    if (withTime) shown.push(formatDateTime(date));
    text = [raw, ...new Set(shown)].join(' ');
  }
  if (dateSearchCache.size > 10000) dateSearchCache.clear();
  dateSearchCache.set(key, text);
  return text;
};

// A view's groups (hidden or folded up, by key) after its column's choices are renamed (old value to
// new): each key follows its choice, two that become one kept once. null if none changed.
export const renamedGroupKeys = (keys, renames) => {
  if (!Array.isArray(keys) || !keys.length || !renames?.size) return null;
  const next = [...new Set(keys.map((key) => renames.get(key) ?? key))];
  return next.length === keys.length && next.every((key, i) => key === keys[i]) ? null : next;
};

// ---------------------------------------------------------------------------
// Saved views (persisted, filterable Table / Gallery / Board views)
// ---------------------------------------------------------------------------
export const VIEW_TYPES = ['TABLE', 'GALLERY', 'BOARD', 'LIST'];

export const VIEW_TYPE_LABELS = { TABLE: 'Table', GALLERY: 'Gallery', BOARD: 'Board', LIST: 'List' };

export const OPERATOR_LABELS = {
  is: 'is',
  is_not: 'is not',
  is_any_of: 'is any of',
  is_none_of: 'is none of',
  contains: 'contains',
  not_contains: 'does not contain',
  is_empty: 'is empty',
  is_not_empty: 'is not empty',
  gt: '>',
  gte: '≥',
  lt: '<',
  lte: '≤',
  before: 'before',
  after: 'after',
  on_or_before: 'on or before',
  on_or_after: 'on or after',
  is_checked: 'is checked',
  is_unchecked: 'is unchecked',
  is_me: 'is me',
  is_not_me: 'is not me',
};

export const operatorsForFieldType = (type) => {
  switch (type) {
    case 'CHECKBOX':
      return ['is_checked', 'is_unchecked'];
    case 'NUMBER':
      return ['is', 'is_not', 'gt', 'gte', 'lt', 'lte', 'is_empty', 'is_not_empty'];
    case 'DATE':
      return ['is', 'is_not', 'before', 'after', 'on_or_before', 'on_or_after', 'is_empty', 'is_not_empty'];
    case 'SELECT':
      return ['is', 'is_not', 'is_any_of', 'is_none_of', 'is_empty', 'is_not_empty'];
    case 'MULTI_SELECT':
    case 'RELATION':
      return ['contains', 'not_contains', 'is_empty', 'is_not_empty'];
    case 'PERSON':
      return ['is_me', 'is_not_me', 'contains', 'not_contains', 'is_empty', 'is_not_empty'];
    default:
      return ['is', 'is_not', 'contains', 'not_contains', 'is_empty', 'is_not_empty'];
  }
};

export const operatorNeedsValue = (operator) =>
  !['is_empty', 'is_not_empty', 'is_checked', 'is_unchecked', 'is_me', 'is_not_me'].includes(operator);

// Operators whose value is a list of choices ("is any of" Doing, Done)
export const LIST_OPERATORS = ['is_any_of', 'is_none_of'];
const listOf = (value) =>
  (Array.isArray(value) ? value : [value]).filter((item) => item != null && String(item).trim() !== '').map(String);

/** A rule's value as `operator` takes it: one choice becomes a list of one, a list its first. */
export const valueForOperator = (value, operator) => {
  if (LIST_OPERATORS.includes(operator)) return listOf(value);
  return Array.isArray(value) ? (value[0] ?? null) : value;
};

/** Whether a rule has its value yet (one still waiting for it filters nothing). */
export const ruleHasValue = (rule) => {
  if (!operatorNeedsValue(rule?.operator)) return true;
  if (Array.isArray(rule?.value)) return rule.value.some((item) => String(item ?? '').trim() !== '');
  return String(rule?.value ?? '').trim() !== '';
};

export const normalizeViewType = (value) => {
  const upper = typeof value === 'string' ? value.trim().toUpperCase() : '';
  return VIEW_TYPES.includes(upper) ? upper : 'TABLE';
};

export const normalizeViewConfig = (config) => {
  const src = config && typeof config === 'object' && !Array.isArray(config) ? config : {};
  const rawFilters = src.filters && typeof src.filters === 'object' ? src.filters : {};
  const rules = Array.isArray(rawFilters.rules)
    ? rawFilters.rules
        .filter((rule) => rule && typeof rule === 'object' && rule.fieldId && rule.operator)
        .map((rule) => ({
          fieldId: String(rule.fieldId),
          operator: String(rule.operator),
          value: rule.value === undefined ? null : rule.value,
        }))
    : [];
  const sorts = Array.isArray(src.sorts)
    ? src.sorts
        .filter((sort) => sort && typeof sort === 'object' && sort.fieldId)
        .map((sort) => ({ fieldId: String(sort.fieldId), direction: sort.direction === 'desc' ? 'desc' : 'asc' }))
    : [];
  const hiddenFieldIds = Array.isArray(src.hiddenFieldIds)
    ? src.hiddenFieldIds.filter((id) => typeof id === 'string')
    : [];
  return {
    filters: { match: rawFilters.match === 'OR' ? 'OR' : 'AND', rules },
    sorts,
    hiddenFieldIds,
    groupFieldId: typeof src.groupFieldId === 'string' ? src.groupFieldId : null,
    // The groups (a board's columns, by key) the view hides, and those folded up
    hiddenGroups: Array.isArray(src.hiddenGroups) ? src.hiddenGroups.filter((key) => typeof key === 'string') : [],
    collapsedGroups: Array.isArray(src.collapsedGroups) ? src.collapsedGroups.filter((key) => typeof key === 'string') : [],
    cardColorFieldId: typeof src.cardColorFieldId === 'string' ? src.cardColorFieldId : null,
    cardColorStyle: src.cardColorStyle === 'tint' ? 'tint' : 'stripe',
    cardFieldId: typeof src.cardFieldId === 'string' ? src.cardFieldId : null,
    // Gallery cards: the columns they show (null: every column the view shows), and how many of a
    // cover's linked rows show before "Show more"
    cardFieldIds: Array.isArray(src.cardFieldIds) ? src.cardFieldIds.filter((id) => typeof id === 'string') : null,
    coverMaxItems: Number.isInteger(src.coverMaxItems) && src.coverMaxItems >= 1 ? src.coverMaxItems : null,
    // Gallery cards in their colours (select options, linked rows', their own row's)
    showColors: src.showColors === true,
    // A list view: the URL column whose link a row opens, rather than its page
    openFieldId: typeof src.openFieldId === 'string' ? src.openFieldId : null,
  };
};
