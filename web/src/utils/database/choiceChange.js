import { getMultiSelectValuesFromRaw } from './cellValues';

/**
 * What a select's cell becomes when the column's choices change: a renamed choice follows its new
 * name; one no longer a choice is kept aside (shown greyed until replaced, as after a type change)
 * rather than lost; and a kept one that's a choice again comes back. Null if nothing changes.
 *
 * raw: the cell's value, kept: what's kept for it, allowed: the choices now (a Set), renames: a
 * Map of old name to new. Returns { value, kept }, either undefined for none.
 */
export const settleChoiceCell = (type, raw, kept, allowed, renames) => {
  const rename = (choice) => renames.get(choice) ?? choice;
  const keptList = (Array.isArray(kept) ? kept : typeof kept === 'string' && kept ? [kept] : []).map(String);
  if (type === 'SELECT') {
    const current = typeof raw === 'string' ? raw.trim() : '';
    const keptNow = keptList.length === 1 ? rename(keptList[0]) : null;
    if (!current) {
      // Kept, and a choice again: back as the value
      return keptNow && allowed.has(keptNow) ? { value: keptNow, kept: undefined } : null;
    }
    const next = rename(current);
    if (allowed.has(next)) return next === current ? null : { value: next, kept: keptNow ?? (kept || undefined) };
    return { value: undefined, kept: current };
  }
  const values = getMultiSelectValuesFromRaw(raw);
  const all = [...new Set([...values, ...keptList].map(rename))];
  const value = all.filter((choice) => allowed.has(choice));
  const stillKept = all.filter((choice) => !allowed.has(choice));
  const same = (a, b) => a.length === b.length && a.every((item, index) => item === b[index]);
  if (same(value, values) && same(stillKept, keptList)) return null;
  return { value: value.length ? value : undefined, kept: stillKept.length ? stillKept : undefined };
};

// The choices a column's options panel saves (draft: { value, color, was }, was the name when it
// opened), the renames its cells follow, and a note for each row on what saving does to it. A choice
// left as it was keeps its name (blanked too: its × removes it). One typed or renamed to the name of
// another (whatever the case) joins it, cells and all, and the one left as it was keeps its colour;
// choices both left as they were stay apart ("Open" and "open", say).
export const settledOptionsDraft = (draft) => {
  const typedOf = (choice) => String(choice?.value ?? '').trim();
  const isUntouched = (choice) => !!choice?.was && (!typedOf(choice) || typedOf(choice) === choice.was);
  // The names of the choices left as they were: the others join them
  const untouchedNames = new Map();
  draft.forEach((choice) => {
    if (isUntouched(choice) && !untouchedNames.has(choice.was.toLowerCase())) untouchedNames.set(choice.was.toLowerCase(), choice.was);
  });
  const byName = new Map();
  const choices = [];
  const renames = new Map();
  const notes = draft.map((choice) => {
    const was = choice?.was || null;
    const typed = typedOf(choice);
    const value = typed || was;
    if (!value) return '';
    const key = value.toLowerCase();
    const color = typeof choice?.color === 'string' && choice.color.trim() ? choice.color.trim() : null;
    if (isUntouched(choice)) {
      if (byName.get(key) === value) return '';
      if (!byName.has(key)) byName.set(key, value);
      choices.push({ value, color });
      return typed ? '' : `Kept as "${was}": use × to remove it`;
    }
    const same = untouchedNames.get(key) || byName.get(key);
    if (same) {
      if (was && was !== same) renames.set(was, same);
      return was ? `Joins "${same}", with its cells` : `Already a choice: "${same}"`;
    }
    byName.set(key, value);
    choices.push({ value, color });
    if (was && was !== value) renames.set(was, value);
    return '';
  });
  return { choices, renames, notes };
};
