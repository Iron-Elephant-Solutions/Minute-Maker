(function exposeRegenerationConfirmation(root) {
  function wireRegenerationConfirmation({ panel, trigger, confirm, cancel, onConfirm }) {
    function close() {
      panel.classList.add('is-hidden');
    }

    trigger.addEventListener('click', () => {
      panel.classList.remove('is-hidden');
      cancel.focus();
    });
    cancel.addEventListener('click', close);
    confirm.addEventListener('click', () => {
      close();
      onConfirm();
    });

    return { close };
  }

  root.wireRegenerationConfirmation = wireRegenerationConfirmation;
  if (typeof module !== 'undefined') module.exports = { wireRegenerationConfirmation };
})(typeof window !== 'undefined' ? window : globalThis);
