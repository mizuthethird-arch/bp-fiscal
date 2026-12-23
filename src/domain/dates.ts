const madrid = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Madrid',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  hourCycle: 'h23',
});

const CLOSE_OF_DAY_HOUR = 2;

/** The calendar date, YYYY-MM-DD, of a moment in Madrid: the issue date the AEAT gets. */
export function calendarDateOf(moment: Date): string {
  return madrid.format(moment).slice(0, 10);
}

/** The business date of a moment in Madrid: until the 02:00 close, the night belongs to the previous day. */
export function businessDateOf(moment: Date): string {
  const date = calendarDateOf(moment);
  if (Number(madrid.format(moment).slice(-2)) >= CLOSE_OF_DAY_HOUR) return date;
  const previous = new Date(`${date}T00:00:00Z`);
  previous.setUTCDate(previous.getUTCDate() - 1);
  return previous.toISOString().slice(0, 10);
}

/** Turns YYYY-MM-DD into the DD-MM-YYYY form the AEAT uses. */
export function aeatDate(date: string): string {
  const [year, month, day] = date.split('-');
  return `${String(day)}-${String(month)}-${String(year)}`;
}
