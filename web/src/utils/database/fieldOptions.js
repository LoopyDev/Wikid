// Database fields: their types and options, and which fields are system-managed or locked.

export const fieldTypes = [
  { value: 'TEXT', label: 'Text' },
  { value: 'NUMBER', label: 'Number' },
  { value: 'DATE', label: 'Date' },
  { value: 'CHECKBOX', label: 'Checkbox' },
  { value: 'SELECT', label: 'Select' },
  { value: 'MULTI_SELECT', label: 'Multi-select' },
  { value: 'RELATION', label: 'Relation' },
  { value: 'LINKED_FROM', label: 'Linked from' },
  { value: 'PERSON', label: 'Person' },
  { value: 'URL', label: 'URL' },
];

export const fieldTypeIcons = {
  TEXT: 'Tx',
  NUMBER: '#',
  DATE: 'Dt',
  CHECKBOX: '[]',
  SELECT: 'Sel',
  MULTI_SELECT: 'Mul',
  RELATION: 'Rel',
  LINKED_FROM: 'Lnk',
  PERSON: '@',
  URL: 'URL',
};

export const formatFieldType = (type) => fieldTypes.find((entry) => entry.value === type)?.label || type || 'Field';

export const normalizeChoice = (choice) => {
  if (typeof choice === 'string') {
    const value = choice.trim();
    return value ? { value, color: null } : null;
  }
  if (choice && typeof choice === 'object') {
    const value = typeof choice.value === 'string' ? choice.value.trim() : '';
    if (!value) return null;
    const label = typeof choice.label === 'string' ? choice.label.trim() : '';
    const color = typeof choice.color === 'string' && choice.color.trim() ? choice.color.trim() : null;
    return { value, label: label || null, color };
  }
  return null;
};

export const normalizeFieldOptions = (field) => {
  const options = field?.options && typeof field.options === 'object' && !Array.isArray(field.options) ? field.options : {};
  const rawChoices = Array.isArray(options.choices) ? options.choices : [];
  const choices = rawChoices.map(normalizeChoice).filter(Boolean);
  return { ...options, choices };
};

// A column's options after its type changes: what the new type uses (from before, if it had it),
// and what the old type had that the new one doesn't use kept aside (options.earlier), so changing
// back brings back a select's choices (their colours and order), a person column's "several" and
// the database a relation links to (whose links were kept beside the cells). Kept the same as the
// server's (api/src/utils/column-change.util.ts).
const isSelectType = (type) => type === 'SELECT' || type === 'MULTI_SELECT';
export const optionsForTypeChange = (fromType, options, toType) => {
  const current = options && typeof options === 'object' && !Array.isArray(options) ? options : {};
  const earlier = current.earlier && typeof current.earlier === 'object' && !Array.isArray(current.earlier) ? { ...current.earlier } : {};
  if (isSelectType(fromType) && Array.isArray(current.choices)) earlier.choices = current.choices;
  if (fromType === 'PERSON' && typeof current.allowMultiple === 'boolean') earlier.allowMultiple = current.allowMultiple;
  if (fromType === 'RELATION' && current.relation && typeof current.relation === 'object') earlier.relation = current.relation;
  const next = {};
  if (isSelectType(toType)) {
    next.choices = Array.isArray(earlier.choices) ? earlier.choices : [];
    delete earlier.choices;
  }
  if (toType === 'PERSON') {
    if (typeof earlier.allowMultiple === 'boolean') next.allowMultiple = earlier.allowMultiple;
    delete earlier.allowMultiple;
  }
  if (toType === 'RELATION') {
    if (earlier.relation) next.relation = earlier.relation;
    delete earlier.relation;
  }
  if (Object.keys(earlier).length) next.earlier = earlier;
  return next;
};

export const getFieldSource = (field) => normalizeFieldOptions(field).source || null;

export const isMembersField = (field) => getFieldSource(field) === 'members';

// A column of workspace members, holding their user ids: a Person column, or a wiki's Owners
export const isPersonField = (field) => field?.type === 'PERSON';
export const isPeopleField = (field) => isPersonField(field) || isMembersField(field);
// A person column showing who added each row: kept on the row, set when it's added
export const isCreatedByField = (field) => isPersonField(field) && getFieldSource(field) === 'createdBy';
export const CREATED_BY_OPTIONS = { source: 'createdBy', readonly: true };
// Whether a column holds several values (people included) rather than one
export const holdsSeveral = (field) =>
  field?.type === 'MULTI_SELECT' || (isPersonField(field) && normalizeFieldOptions(field).allowMultiple === true);

export const isPageField = (field) => getFieldSource(field) === 'page';

export const isLastEditedField = (field) => getFieldSource(field) === 'lastEdited';

export const isAssetTagField = (field) => getFieldSource(field) === 'assetTag';

export const isRelationField = (field) => field?.type === 'RELATION';

export const getRelationConfig = (field) => {
  const options = normalizeFieldOptions(field);
  const relation = options?.relation;
  if (!relation || typeof relation !== 'object' || Array.isArray(relation)) return null;
  const pageId = typeof relation.pageId === 'string' ? relation.pageId.trim() : '';
  if (!pageId) return null;
  const rawHistory = relation.history;
  let history = null;
  if (rawHistory === true) {
    history = { enabled: true, pageId: '' };
  } else if (rawHistory && typeof rawHistory === 'object' && !Array.isArray(rawHistory) && rawHistory.enabled === true) {
    const historyPageId = typeof rawHistory.pageId === 'string' ? rawHistory.pageId.trim() : '';
    history = { enabled: true, pageId: historyPageId || '' };
  }
  return { pageId, allowMultiple: relation.allowMultiple === true, history };
};

// The other side of a relation: the rows of another database whose relation links to each row.
// Worked out from that relation, so its cells can't be edited here.
export const isLinkedFromField = (field) => field?.type === 'LINKED_FROM';

/** The relation a "Linked from" field follows: { pageId (its database), fieldId }, or null. */
export const getLinkedFromConfig = (field) => {
  const linkedFrom = normalizeFieldOptions(field)?.linkedFrom;
  if (!linkedFrom || typeof linkedFrom !== 'object' || Array.isArray(linkedFrom)) return null;
  const pageId = typeof linkedFrom.pageId === 'string' ? linkedFrom.pageId.trim() : '';
  const fieldId = typeof linkedFrom.fieldId === 'string' ? linkedFrom.fieldId.trim() : '';
  return pageId && fieldId ? { pageId, fieldId } : null;
};

export const isSystemField = (field) => {
  const source = getFieldSource(field);
  return source === 'page' || source === 'members' || source === 'lastEdited';
};

export const isFieldTypeLocked = (field) => isSystemField(field) || isAssetTagField(field) || isCreatedByField(field);

export const isFieldOptionsLocked = (field) => isSystemField(field) || isAssetTagField(field) || isCreatedByField(field);

export const isFieldDeleteLocked = (field) => isSystemField(field);

export const isFieldReadOnly = (field) => {
  const options = normalizeFieldOptions(field);
  if (options.source === 'lastEdited' || options.source === 'createdBy') return true;
  if (options.source === 'page') return !!options.readonly;
  return !!options.readonly;
};

export const isPageFieldEditable = (field) => isPageField(field) && !normalizeFieldOptions(field).readonly;

export const isSelectField = (field) => field?.type === 'SELECT' || field?.type === 'MULTI_SELECT';

export const getMultiSelectChoiceValues = (options) => {
  const normalized = normalizeFieldOptions({ options });
  return normalized.choices.map((choice) => choice.value).filter(Boolean);
};
