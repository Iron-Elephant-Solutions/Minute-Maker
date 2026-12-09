const test = require('node:test');
const assert = require('node:assert/strict');
const { JobManager } = require('../src/jobs');

test('job manager rejects concurrent jobs and broadcasts progress', async () => {
  const updates = [];
  const manager = new JobManager((update) => updates.push(update));
  let release;
  const blocker = new Promise((resolve) => { release = resolve; });

  const first = manager.start({ eventId: 'event-1', kind: 'transcription' }, async ({ update }) => {
    update({ stage: 'audio', percent: 25, message: 'Extracting audio' });
    await blocker;
    return 'transcript';
  });
  await Promise.resolve();

  assert.throws(
    () => manager.start({ eventId: 'event-2', kind: 'minutes' }, async () => 'minutes'),
    /already in progress/i,
  );
  assert.equal(manager.current().eventId, 'event-1');
  assert.ok(updates.some((update) => update.percent === 25));

  release();
  assert.equal(await first, 'transcript');
  assert.equal(manager.current(), null);
  assert.equal(updates.at(-1), null);
});

test('job manager cancels the active operation', async () => {
  const updates = [];
  let aborted = false;
  const manager = new JobManager((update) => updates.push(update));
  const job = manager.start(
    { eventId: 'event-1', kind: 'minutes' },
    async ({ signal }) => new Promise((resolve) => {
      signal.addEventListener('abort', () => {
        aborted = true;
        resolve('cancelled');
      });
    }),
  );
  await Promise.resolve();

  assert.equal(manager.cancel(), true);
  assert.equal(await job, 'cancelled');
  assert.equal(aborted, true);
});
