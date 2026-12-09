(function exposeUnsavedWork(root) {
  function createDebouncedAction(action, delay = 1500, setTimer = setTimeout, clearTimer = clearTimeout) {
    let timer;
    let pending = null;

    function schedule() {
      if (timer) clearTimer(timer);
      timer = setTimer(() => {
        timer = undefined;
        pending = Promise.resolve(action()).finally(() => {
          pending = null;
        });
      }, delay);
    }

    async function flush() {
      if (timer) {
        clearTimer(timer);
        timer = undefined;
      }
      if (pending) return pending;
      return Promise.resolve(action());
    }

    function cancel() {
      if (timer) clearTimer(timer);
      timer = undefined;
    }

    return { schedule, flush, cancel };
  }

  function canLeaveDirtyMinutes(isDirty, confirmLeave) {
    return !isDirty || confirmLeave('You have unsaved minutes. Leave without saving them?');
  }

  const api = { createDebouncedAction, canLeaveDirtyMinutes };
  root.unsavedWork = api;
  if (typeof module !== 'undefined') module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
