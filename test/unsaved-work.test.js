const test = require('node:test');
const assert = require('node:assert/strict');
const { createDebouncedAction, canLeaveDirtyMinutes } = require('../src/renderer/unsaved-work');

test('debounced action runs once after the quiet period', async () => {
  let saved = 0;
  let scheduled;
  const action = createDebouncedAction(
    async () => { saved += 1; },
    1500,
    (callback) => {
      scheduled = callback;
      return 1;
    },
    () => { scheduled = undefined; },
  );

  action.schedule();
  action.schedule();
  assert.equal(saved, 0);
  await scheduled();
  assert.equal(saved, 1);
});

test('flushing saves immediately and cancels the timer', async () => {
  let saved = 0;
  let scheduled;
  const action = createDebouncedAction(
    async () => { saved += 1; },
    1500,
    (callback) => {
      scheduled = callback;
      return 1;
    },
    () => { scheduled = undefined; },
  );

  action.schedule();
  await action.flush();
  scheduled?.();
  assert.equal(saved, 1);
});

test('dirty minutes block leaving unless the user confirms', () => {
  assert.equal(canLeaveDirtyMinutes(false, () => false), true);
  assert.equal(canLeaveDirtyMinutes(true, () => false), false);
  assert.equal(canLeaveDirtyMinutes(true, () => true), true);
});
