/**
 * @param {unknown} value
 * @returns {Date | null}
 */
export function parseDate(value) {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Format as locale date string (date only).
 * @param {unknown} value
 * @returns {string}
 */
export function formatDate(value) {
  const d = parseDate(value);
  return d ? d.toLocaleDateString() : '';
}

/**
 * A date cell's value (YYYY-MM-DD) as a card shows it: 25 Dec 2026, in the browser's own order. That
 * day where you are (new Date() would read it as midnight in London, the day before further west).
 * @param {unknown} value
 * @returns {string}
 */
export function formatDayValue(value) {
  if (!value) return '';
  // (A day kept with a time, as from a text column changed to a date: still that day)
  const day = /^(\d{4})-(\d{2})-(\d{2})(?:$|T00:00(?::00(?:\.0+)?)?(?:Z|[+-]00:?00)?$)/.exec(String(value));
  const d = day ? new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])) : parseDate(value);
  return d ? d.toLocaleDateString(undefined, { dateStyle: 'medium' }) : String(value);
}

/**
 * Format as locale date + time string.
 * @param {unknown} value
 * @returns {string}
 */
export function formatDateTime(value) {
  const d = parseDate(value);
  return d ? d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '';
}
