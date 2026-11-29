/** Undefined means an invalid URL choice. Null selects the summary. */
export function parseOutlineTopic(value: string | string[] | undefined): number | null | undefined {
  if (value === undefined) return null;
  if (typeof value !== "string" || !/^[1-9]\d*$/.test(value)) return undefined;
  const topic = Number(value);
  return Number.isSafeInteger(topic) ? topic : undefined;
}
