// Makes Chromium behave like the WKWebView of macOS 12 Monterey as first shipped (Safari 15.0-15.3) for the parts the
// panes depend on: `new RegExp` refuses lookbehind (Safari < 16.4), and Array.prototype.at and Object.hasOwn are
// missing (Safari < 15.4). Regex literals cannot be intercepted, but the built bundles carry lookbehind only as
// `new RegExp(...)` because esbuild lowers such literals. Injected by journey.mjs before the page's scripts. Not shipped.
(() => {
  const NativeRegExp = window.RegExp;
  const refuse = (pattern) => {
    const source = pattern instanceof NativeRegExp ? pattern.source : String(pattern);
    if (/\(\?<[!=]/.test(source)) throw new SyntaxError("Invalid regular expression: invalid group specifier name");
  };
  window.RegExp = new Proxy(NativeRegExp, {
    construct(target, args) { refuse(args[0]); return Reflect.construct(target, args); },
    apply(target, self, args) { refuse(args[0]); return Reflect.apply(target, self, args); },
  });
  delete Array.prototype.at;
  delete String.prototype.at;
  delete Object.hasOwn;
})();
