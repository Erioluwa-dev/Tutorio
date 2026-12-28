// Some WebViews expose Tauri only on the main frame. Use the same-origin parent
// bridge before the conversation and run panes initialise their clients.
const embeddedCourse =
  window.parent !== window &&
  new URLSearchParams(location.search).has('embedded') &&
  window.parent.location.origin === location.origin &&
  !!window.parent.redePrepareClose;
if (embeddedCourse) {
  window.__TAURI__ ??= window.parent.__TAURI__;
  document.documentElement.classList.add('embedded-course');
}
