(() => {
  const splash = document.getElementById('splash');
  const storage = document.getElementById('storage-status');
  const reload = splash.querySelector('button');
  const slow = setTimeout(() => {
    splash.querySelector('[role="status"]').textContent = 'Still opening your workspace…';
    reload.hidden = false;
    reload.onclick = () => location.reload();
  }, 8000);

  const observer = new MutationObserver(() => {
    if (!storage.hidden) dismiss(false);
  });
  observer.observe(storage, { attributes: true, attributeFilter: ['hidden'] });

  function remove() {
    observer.disconnect();
    splash.remove();
    delete window.dismissRedeSplash;
  }

  function dismiss(fade) {
    clearTimeout(slow);
    if (!fade || !storage.hidden) return remove();
    reload.hidden = true;
    splash.classList.add('closing');
    setTimeout(remove, 180);
  }

  window.dismissRedeSplash = dismiss;
})();
