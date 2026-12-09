const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { receiveWorkerRequest, sendWorkerMessage } = require('../src/worker-runtime');

test('worker runtime sends and receives utility-process messages', async () => {
  const messages = [];
  let requestListener;
  const port = {
    postMessage(message) { messages.push(message); },
    once(event, listener) { if (event === 'message') requestListener = listener; },
  };

  const requestPromise = receiveWorkerRequest(port);
  requestListener({ data: { cacheDir: '/models' } });
  sendWorkerMessage(port, { type: 'ready' });

  assert.deepEqual(await requestPromise, { cacheDir: '/models' });
  assert.deepEqual(messages, [{ type: 'ready' }]);
});

test('main delegates both local models to worker processes', async () => {
  const main = await fs.readFile(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');

  assert.match(main, /utilityProcess/);
  assert.match(main, /transcribe-worker\.js/);
  assert.match(main, /minutes-worker\.js/);
  assert.doesNotMatch(main, /@huggingface\/transformers/);
  assert.doesNotMatch(main, /\bpipeline\(/);
});
