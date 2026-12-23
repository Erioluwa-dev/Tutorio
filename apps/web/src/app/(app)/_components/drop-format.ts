/** `2026-11-03` as "Tue 3 Nov 2026". Read as UTC so the day never shifts with the viewer's time zone. */
export function classDate(takenOn: string): string {
  const date = new Date(`${takenOn}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return takenOn;
  return new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(date);
}

export function dropStatusLabel(status: "processing" | "ready", needsFiles: boolean): string {
  if (needsFiles) return "Needs files";
  return status === "ready" ? "Ready" : "Processing";
}
