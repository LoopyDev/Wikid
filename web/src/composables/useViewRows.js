import { computed } from 'vue';
import { isLastEditedField, isPageField, normalizeFieldOptions } from '../utils/database/fieldOptions';
import { formatDateTime, formatDayValue } from '../utils/date-format';
import { getMultiSelectValues, isEmptyDisplay, isTicked, stringifyValue, valueForField } from '../utils/database/cellValues';
import { LIST_OPERATORS, ruleHasValue, toComparableDate, valueForOperator } from '../utils/database/views';

// The rows a saved view shows: its filters and sort applied to the table's rows, and the board's
// columns and gallery's cards built from them. sortedRows gives them after the table's sort and
// search, which is the order every view shows.
export function useViewRows({ fields, fieldById, tableRows, activeSavedView, isBoardView, hiddenFieldIdSet, displayValueForField, getChoiceLabel, rowPageId, openRowPageOverlay, ensureRowPage, isReadonly, workspace, sortedRows }) {
  const matchesFilterRule = (row, rule) => {
    const field = fieldById.value.get(rule.fieldId);
    if (!field) return true;
    const { operator } = rule;
    const display = displayValueForField(row, field);
    const isEmpty = isEmptyDisplay(display);
    if (operator === 'is_empty') return isEmpty;
    if (operator === 'is_not_empty') return !isEmpty;
    // A person column holding (or not holding) whoever is looking
    if (operator === 'is_me' || operator === 'is_not_me') {
      const ids = getMultiSelectValues(row, field).map(String);
      const mine = !!workspace?.activeUserId && ids.includes(workspace.activeUserId);
      return operator === 'is_me' ? mine : !mine;
    }

    // Any of, or none of, several choices (a select's, or since it became a multi-select, any of its
    // values; an empty cell is none of them)
    if (LIST_OPERATORS.includes(operator)) {
      const picked = valueForOperator(rule.value, operator).map((item) => item.trim().toLowerCase());
      const values = (Array.isArray(display) ? display : [display]).map((v) => String(v ?? '').trim().toLowerCase()).filter(Boolean);
      const any = values.some((v) => picked.includes(v));
      return operator === 'is_any_of' ? any : !any;
    }

    if (field.type === 'CHECKBOX') {
      const raw = valueForField(row, field);
      const checked = isTicked(raw);
      if (operator === 'is_checked') return checked;
      if (operator === 'is_unchecked') return !checked;
      return true;
    }

    if (field.type === 'NUMBER') {
      // An empty cell isn't 0 (Number('') is): it's "not" any number, and never more or less than one
      const raw = valueForField(row, field);
      const b = Number(rule.value);
      if (Number.isNaN(b)) return false;
      if (raw === '' || raw == null) return operator === 'is_not';
      const a = Number(raw);
      if (Number.isNaN(a)) return false;
      switch (operator) {
        case 'is':
          return a === b;
        case 'is_not':
          return a !== b;
        case 'gt':
          return a > b;
        case 'gte':
          return a >= b;
        case 'lt':
          return a < b;
        case 'lte':
          return a <= b;
        default:
          return true;
      }
    }

    if (field.type === 'DATE') {
      const a = toComparableDate(valueForField(row, field));
      const b = toComparableDate(rule.value);
      if (b == null) return false;
      // A row with no date isn't on that day (it's "not" it), and is never before or after one
      if (a == null) return operator === 'is_not';
      switch (operator) {
        case 'is':
          return a === b;
        case 'is_not':
          return a !== b;
        case 'before':
          return a < b;
        case 'after':
          return a > b;
        case 'on_or_before':
          return a <= b;
        case 'on_or_after':
          return a >= b;
        default:
          return true;
      }
    }

    if (field.type === 'MULTI_SELECT' || field.type === 'RELATION' || field.type === 'PERSON') {
      const values = (Array.isArray(display) ? display : [display]).map((v) => stringifyValue(v).trim().toLowerCase());
      const needle = String(rule.value ?? '').trim().toLowerCase();
      if (!needle) return operator === 'not_contains';
      // One of the column's choices is a whole value: "Art" isn't in "Artist". Anything else (a linked
      // row or a person typed, an Owners column, a filter saved as text) is found by part of a name
      const isChoice = field.type === 'MULTI_SELECT' && normalizeFieldOptions(field).choices.some((choice) => String(choice.value ?? '').trim().toLowerCase() === needle);
      const has = isChoice ? values.includes(needle) : values.some((v) => v.includes(needle));
      if (operator === 'contains') return has;
      if (operator === 'not_contains') return !has;
      return true;
    }

    // TEXT / URL / SELECT (compared against the displayed label)
    const hay = String(Array.isArray(display) ? display.join(' ') : display ?? '').toLowerCase();
    const needle = String(rule.value ?? '').toLowerCase();
    switch (operator) {
      case 'is':
        return hay === needle;
      case 'is_not':
        return hay !== needle;
      case 'contains':
        return hay.includes(needle);
      case 'not_contains':
        return !hay.includes(needle);
      default:
        return true;
    }
  };
  // Rows after applying the active saved view's filter rules. Built-in Table /
  // Audit views (no saved view active) pass through unchanged.
  const viewFilteredRows = computed(() => {
    const base = tableRows.value;
    const view = activeSavedView.value;
    // A rule still waiting for its value isn't one yet (a new filter, "Name is …", hid every row; as a
    // rule that let every row through, it would undo the others in a "match any" view)
    const rules = (view?.config?.filters?.rules || []).filter((rule) => fieldById.value.has(rule.fieldId) && ruleHasValue(rule));
    if (!rules.length) return base;
    const mode = view.config.filters.match === 'OR' ? 'some' : 'every';
    return base.filter((row) => rules[mode]((rule) => matchesFilterRule(row, rule)));
  });
  // Sorting state for TanStack, derived from the active saved view's config.
  const viewSorting = computed(() =>
    (activeSavedView.value?.config?.sorts || [])
      .filter((sort) => fieldById.value.has(sort.fieldId))
      .map((sort) => ({ id: sort.fieldId, desc: sort.direction === 'desc' }))
  );
  const shownRows = computed(() => sortedRows());
  // --- Gallery / Board derived data ---
  const boardGroupField = computed(() => {
    const id = activeSavedView.value?.config?.groupFieldId;
    return id ? fieldById.value.get(id) || null : null;
  });
  const boardColumns = computed(() => {
    if (!isBoardView.value) return [];
    const field = boardGroupField.value;
    const rowsForBoard = shownRows.value;
    if (!field) {
      return [{ key: '__all__', label: 'All', rows: rowsForBoard }];
    }
    const choices = normalizeFieldOptions(field).choices;
    const groups = new Map();
    choices.forEach((choice) => groups.set(choice.value, []));
    const noneRows = [];
    rowsForBoard.forEach((row) => {
      const value = valueForField(row, field);
      if (value == null || value === '' || !groups.has(value)) {
        noneRows.push(row);
      } else {
        groups.get(value).push(row);
      }
    });
    const columns = choices.map((choice) => ({
      key: choice.value,
      label: getChoiceLabel(field, choice.value) || choice.value,
      color: choice.color || null,
      rows: groups.get(choice.value) || [],
    }));
    columns.push({ key: '__none__', label: 'No value', rows: noneRows });
    return columns;
  });
  // The groups the view shows (not those it hides), and whether one's folded up
  const hiddenGroupSet = computed(() => new Set(activeSavedView.value?.config?.hiddenGroups || []));
  const collapsedGroupSet = computed(() => new Set(activeSavedView.value?.config?.collapsedGroups || []));
  const shownBoardColumns = computed(() => boardColumns.value.filter((column) => !hiddenGroupSet.value.has(column.key)));
  const isGroupCollapsed = (key) => collapsedGroupSet.value.has(key);
  const galleryCardField = computed(() => {
    const id = activeSavedView.value?.config?.cardFieldId;
    return id ? fieldById.value.get(id) || null : null;
  });
  // The columns a card could show under its title: all but the title (shown above) and the cover
  const cardFieldCandidates = computed(() => {
    const titleId = (fields.value.find((field) => isPageField(field)) || fields.value[0])?.id;
    return fields.value.filter((field) => field.id !== titleId && field.id !== galleryCardField.value?.id);
  });
  // Those a Gallery / Board card does show: the ones chosen for the cards, else every one the view shows
  const cardBodyFields = computed(() => {
    const chosen = activeSavedView.value?.config?.cardFieldIds;
    if (Array.isArray(chosen)) return cardFieldCandidates.value.filter((field) => chosen.includes(field.id));
    return cardFieldCandidates.value.filter((field) => !hiddenFieldIdSet.value.has(field.id));
  });
  const rowTitle = (row) => {
    const titleField = fields.value.find((field) => isPageField(field)) || fields.value[0];
    if (!titleField) return 'Untitled';
    const value = displayValueForField(row, titleField);
    const text = Array.isArray(value) ? value.join(', ') : stringifyValue(value);
    return text || 'Untitled';
  };
  // A value as a card (board, gallery, list) shows it: a ticked box as ✓ (an unticked one as
  // nothing), a date as the date box shows one, last edited with its time
  const galleryCardValue = (row, field) => {
    if (field.type === 'CHECKBOX') return isTicked(valueForField(row, field)) ? '✓' : '';
    if (isLastEditedField(field)) return formatDateTime(displayValueForField(row, field));
    if (field.type === 'DATE') return formatDayValue(valueForField(row, field));
    const value = displayValueForField(row, field);
    return Array.isArray(value) ? value.join(', ') : stringifyValue(value);
  };
  // The columns a card shows for this row: those with something in them, and on a board not the one
  // it's grouped by (its column says that already)
  const cardFieldsFor = (row) =>
    cardBodyFields.value.filter((field) => {
      if (isBoardView.value && field.id === boardGroupField.value?.id) return false;
      return galleryCardValue(row, field) !== '';
    });
  const openRowCard = async (row) => {
    const existingId = rowPageId(row);
    if (existingId) {
      if (typeof openRowPageOverlay === 'function') openRowPageOverlay(existingId);
      else workspace.loadPageDoc(existingId);
      return;
    }
    if (isReadonly.value) return;
    const targetPage = await ensureRowPage(row, { title: rowTitle(row) });
    if (targetPage && typeof openRowPageOverlay === 'function') openRowPageOverlay(targetPage);
  };

  return { shownBoardColumns, hiddenGroupSet, isGroupCollapsed, viewFilteredRows, viewSorting, shownRows, boardGroupField, boardColumns, cardBodyFields, cardFieldCandidates, galleryCardField, galleryCardValue, cardFieldsFor, openRowCard, rowTitle };
}
