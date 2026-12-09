const test = require('node:test');
const assert = require('node:assert/strict');
const { wireRegenerationConfirmation } = require('../src/renderer/regeneration-confirmation');

function makeButton() {
  const listeners = new Map();
  return {
    focused: false,
    addEventListener(type, listener) { listeners.set(type, listener); },
    click() { listeners.get('click')?.(); },
    focus() { this.focused = true; },
  };
}

test('minutes regeneration requires explicit confirmation', () => {
  const panel = {
    hidden: true,
    classList: {
      add(className) { if (className === 'is-hidden') panel.hidden = true; },
      remove(className) { if (className === 'is-hidden') panel.hidden = false; },
    },
  };
  const trigger = makeButton();
  const confirm = makeButton();
  const cancel = makeButton();
  let generationCount = 0;

  wireRegenerationConfirmation({
    panel,
    trigger,
    confirm,
    cancel,
    onConfirm: () => { generationCount += 1; },
  });

  trigger.click();
  assert.equal(panel.hidden, false);
  assert.equal(cancel.focused, true);
  assert.equal(generationCount, 0);

  cancel.click();
  assert.equal(panel.hidden, true);
  assert.equal(generationCount, 0);

  trigger.click();
  confirm.click();
  assert.equal(panel.hidden, true);
  assert.equal(generationCount, 1);
});
