const madrid = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Madrid',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** The business date, YYYY-MM-DD, of a moment in the bar's time zone. */
export function businessDateOf(moment: Date): string {
  return madrid.format(moment);
}

/** Turns YYYY-MM-DD into the DD-MM-YYYY form the AEAT uses. */
export function aeatDate(date: string): string {
  const [year, month, day] = date.split('-');
  return `${String(day)}-${String(month)}-${String(year)}`;
}
