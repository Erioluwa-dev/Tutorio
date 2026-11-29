/** An option id as a mark scheme or a solver writes it ("B", "(b)", "b.", "Option B") as the stored id, or null. */
export function normalizeOptionId(raw: string): string | null {
  const m = /^\s*(?:option\s+)?\(?([a-h])\)?\s*[.):]?\s*$/i.exec(raw);
  return m?.[1]?.toLowerCase() ?? null;
}
