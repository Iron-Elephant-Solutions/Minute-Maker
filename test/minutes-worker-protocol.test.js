const test = require('node:test');
const assert = require('node:assert/strict');
const { parseWorkerMessage } = require('../src/minutes-worker-protocol');

test('worker protocol ignores non-JSON stdout lines', () => {
  assert.equal(parseWorkerMessage('loading native library...'), null);
  assert.deepEqual(
    parseWorkerMessage('{"type":"progress","payload":{"percent":42}}'),
    { type: 'progress', payload: { percent: 42 } },
  );
});
