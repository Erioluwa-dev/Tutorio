// The small part of Playwright the walkthrough uses. Playwright is installed in the environment that runs the
// walkthrough, not as a project dependency, so these structural types stand in for its own.
export interface Locator {
  click(opts?: { timeout?: number }): Promise<void>;
  fill(value: string): Promise<void>;
  setInputFiles(files: { name: string; mimeType: string; buffer: Buffer }[]): Promise<void>;
  check(): Promise<void>;
  first(): Locator;
  getByRole(role: string, opts?: { name?: string | RegExp; exact?: boolean }): Locator;
  count(): Promise<number>;
  innerText(): Promise<string>;
  isVisible(): Promise<boolean>;
  waitFor(opts?: { state?: "visible" | "attached" | "hidden"; timeout?: number }): Promise<void>;
  selectOption(value: string): Promise<string[]>;
}

export interface Page {
  goto(url: string, opts?: { waitUntil?: "load" | "domcontentloaded" | "networkidle" }): Promise<unknown>;
  url(): string;
  locator(selector: string, opts?: { hasText?: string | RegExp }): Locator;
  getByRole(role: string, opts?: { name?: string | RegExp; exact?: boolean }): Locator;
  getByLabel(text: string | RegExp, opts?: { exact?: boolean }): Locator;
  getByText(text: string | RegExp, opts?: { exact?: boolean }): Locator;
  screenshot(opts: { path: string; fullPage?: boolean }): Promise<unknown>;
  waitForURL(url: string | RegExp, opts?: { timeout?: number }): Promise<void>;
  waitForSelector(selector: string, opts?: { timeout?: number; state?: "visible" | "attached" | "hidden" }): Promise<unknown>;
  waitForFunction<A>(predicate: (arg: A) => boolean, arg: A, opts?: { timeout?: number }): Promise<unknown>;
  waitForLoadState(state?: "load" | "domcontentloaded" | "networkidle", opts?: { timeout?: number }): Promise<void>;
  setViewportSize(size: { width: number; height: number }): Promise<void>;
  emulateMedia(opts: { media: "print" | "screen" | null }): Promise<void>;
  addScriptTag(opts: { content: string }): Promise<unknown>;
  keyboard: { press(key: string): Promise<void>; type(text: string): Promise<void> };
  evaluate<R, A = undefined>(fn: (arg: A) => R, arg?: A): Promise<R>;
  on(event: "console", handler: (msg: { type(): string; text(): string }) => void): void;
  on(event: "pageerror", handler: (error: Error) => void): void;
  request: { post(url: string, opts?: { data?: unknown }): Promise<{ status(): number; json(): Promise<unknown> }> };
}

export interface Browser {
  newPage(opts?: { viewport?: { width: number; height: number }; deviceScaleFactor?: number }): Promise<Page>;
  close(): Promise<void>;
}

export interface Chromium {
  launch(opts?: { headless?: boolean }): Promise<Browser>;
}
