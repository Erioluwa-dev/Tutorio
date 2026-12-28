(() => {
  'use strict';
  const dialog = document.getElementById('course-workbench');
  dialog.setAttribute('aria-label', 'Course workspace');
  let loading, bridge, leaving;
  let opening = false;
  function loadWorkbench() {
    return new Promise((resolve, reject) => {
      const frame = document.createElement('iframe');
      frame.id = 'course-frame';
      frame.title = 'Course workspace';
      frame.src = 'index.html?embedded';
      const failed = () => reject(Error('Could not load course tools. Close and reopen the workspace to retry.'));
      frame.addEventListener('error', failed, { once: true });
      frame.addEventListener(
        'load',
        () => {
          const tools = frame.contentWindow?.redeCourseBridge;
          if (tools) resolve(tools);
          else failed();
        },
        { once: true },
      );
      dialog.replaceChildren(frame);
    });
  }

  window.redeCourseOpen = async (courseId = '', pane = 'study') => {
    if (opening || leaving || dialog.open || !window.__TAURI__) return false;
    opening = true;
    try {
      await window.redeStorage.flush();
    } catch {
      // The storage adapter has already displayed recovery options in the main view.
      return false;
    } finally {
      opening = false;
    }
    dialog.showModal();
    try {
      bridge = await (loading ??= loadWorkbench());
      if (!dialog.open) return false;
      await bridge.open(courseId, pane);
      return dialog.open;
    } catch (error) {
      loading = bridge = undefined;
      const message = document.createElement('p');
      message.textContent = error.message || String(error);
      const close = document.createElement('button');
      close.textContent = 'Back to chat';
      close.onclick = () => dialog.close();
      dialog.replaceChildren(message, close);
      return false;
    }
  };

  async function leave() {
    if (!dialog.open) return true;
    if (bridge && !(await bridge.leave())) return false;
    dialog.close();
    try {
      await window.redeRefreshCourses();
    } catch {
      const foot = document.getElementById('foot');
      foot.textContent = 'Could not refresh courses. Reopen the course workspace to retry.';
      foot.setAttribute('role', 'alert');
    }
    return true;
  }
  window.redePrepareClose = () => {
    leaving ??= leave().finally(() => {
      leaving = undefined;
    });
    return leaving;
  };
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    void window.redePrepareClose();
  });
})();
