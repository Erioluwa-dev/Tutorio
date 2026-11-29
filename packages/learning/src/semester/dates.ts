/** Codes are compared without case/space differences and with an optional LAG- prefix. */
export function normalizeTimetableCode(code: string): string {
  return code.toUpperCase().replace(/\s+/g, "").replace(/^LAG-/, "");
}

export function parseExamDate(date: string, time: string, now: Date): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  if (time !== "" && !/^\d{2}:\d{2}$/.test(time)) return null;
  const [year = 0, month = 0, day = 0] = date.split("-").map(Number);
  const [hour = 9, minute = 0] = time === "" ? [] : time.split(":").map(Number);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || hour < 0 || minute < 0) return null;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day) || day > daysInMonth) return null;
  // Africa/Lagos is UTC+01:00.
  const result = new Date(Date.UTC(year, month - 1, day, hour, minute) - 60 * 60_000);
  if (!Number.isFinite(result.getTime()) || result.getTime() < now.getTime() || result.getTime() > now.getTime() + 365 * 86400_000) return null;
  return result;
}
