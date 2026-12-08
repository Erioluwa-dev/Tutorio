export interface OutlineModule {
  title: string;
  topics: string[];
}
export interface Outline {
  modules: OutlineModule[];
}
export function parseOutline(input: { html?: string | undefined; text: string }): Outline;
export function outlineSummary(outline: Outline): string;
export function outlineToText(outline: Outline): string;
export function looksLikeOutline(input: { html?: string | undefined; text: string }): boolean;
