const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { receiveWorkerRequest, sendWorkerMessage } = require('../src/worker-runtime');
const { runModelWorker } = require('../src/model-worker');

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

test('worker failures are logged before falling back', async (context) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'minute-maker-worker-test-'));
  context.after(() => fs.rm(directory, { recursive: true, force: true }));
  const workerPath = path.join(directory, 'worker.js');
  await fs.writeFile(workerPath, `
    process.stdin.resume();
    process.stdin.on('end', () => {
      if (process.env.ELECTRON_RUN_AS_NODE === '1') {
        console.error('native dependency failed');
        console.log(JSON.stringify({ type: 'error', message: 'model failed' }));
        process.exitCode = 1;
      } else {
        console.log(JSON.stringify({ type: 'ready', result: 'ok' }));
      }
    });
  `);
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (message) => warnings.push(message);
  try {
    const result = await runModelWorker({
      modulePath: workerPath,
      request: { transcript: 'private transcript' },
      utilityProcess: { fork() { throw new Error('utility launch failed'); } },
      serviceName: 'Minutes AI',
      nodeFallbackPath: process.execPath,
    });
    assert.equal(result, 'ok');
  } finally {
    console.warn = originalWarn;
  }
  assert.equal(warnings.length, 2);
  assert.match(warnings[0], /Minutes AI.*utility worker failed.*utility launch failed/);
  assert.match(warnings[1], /Minutes AI.*electron-node worker failed.*exit code 1.*model failed/);
  assert.match(warnings[1], /native dependency failed/);
  assert.doesNotMatch(warnings.join('\n'), /private transcript/);
});

test('utility worker exit logs its error and stderr', async () => {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.postMessage = () => {};
  const warnings = [];
  const result = runModelWorker({
    modulePath: 'unused',
    request: {},
    utilityProcess: { fork: () => child },
    serviceName: 'Minutes AI',
    onDiagnostic: (message) => warnings.push(message),
    allowFallback: false,
  });
  child.emit('spawn');
  child.stderr.emit('data', Buffer.from('native stack trace'));
  child.emit('message', { type: 'stage', stage: 'loading model runtime' });
  child.emit('message', { type: 'error', message: 'utility failed' });
  child.emit('exit', 1);
  await assert.rejects(result, /utility failed/);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /Minutes AI.*utility worker failed.*exit code 1.*utility failed/);
  assert.match(warnings[0], /stage: loading model runtime/);
  assert.match(warnings[0], /native stack trace/);
});

test('fallback logs signal termination before retrying', { skip: process.platform === 'win32' }, async (context) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'minute-maker-worker-test-'));
  context.after(() => fs.rm(directory, { recursive: true, force: true }));
  const workerPath = path.join(directory, 'worker.js');
  await fs.writeFile(workerPath, `
    process.stdin.resume();
    process.stdin.on('end', () => {
      if (process.env.ELECTRON_RUN_AS_NODE === '1') {
        process.stdout.write(JSON.stringify({ type: 'stage', stage: 'loading minutes model' }) + '\\n', () => process.kill(process.pid, 'SIGTERM'));
      }
      else console.log(JSON.stringify({ type: 'ready', result: 'ok' }));
    });
  `);
  const warnings = [];
  const result = await runModelWorker({
    modulePath: workerPath,
    request: {},
    utilityProcess: { fork() { throw new Error('utility launch failed'); } },
    nodeFallbackPath: process.execPath,
    onDiagnostic: (message) => warnings.push(message),
  });
  assert.equal(result, 'ok');
  assert.match(warnings[1], /electron-node worker failed \(signal SIGTERM\).*stage: loading minutes model.*terminated by signal SIGTERM/);
});

test('preferred portable Node runs before Electron workers', async (context) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'minute-maker-worker-test-'));
  context.after(() => fs.rm(directory, { recursive: true, force: true }));
  const workerPath = path.join(directory, 'worker.js');
  await fs.writeFile(workerPath, `
    process.stdin.resume();
    process.stdin.on('end', () => console.log(JSON.stringify({ type: 'ready', result: 'portable' })));
  `);
  let utilityStarted = false;
  const result = await runModelWorker({
    modulePath: workerPath,
    request: {},
    utilityProcess: { fork() { utilityStarted = true; throw new Error('unexpected utility'); } },
    nodeFallbackPath: process.execPath,
    preferPortableNode: true,
  });
  assert.equal(result, 'portable');
  assert.equal(utilityStarted, false);
});

test('preferred portable Node falls back to utility after a launch failure', async () => {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.postMessage = () => child.emit('message', { type: 'ready', result: 'utility' });
  child.kill = () => {};
  const diagnostics = [];
  const result = await runModelWorker({
    modulePath: 'unused',
    request: {},
    utilityProcess: { fork() { queueMicrotask(() => child.emit('spawn')); return child; } },
    nodeFallbackPath: path.join(os.tmpdir(), 'minute-maker-nonexistent-node', 'node'),
    preferPortableNode: true,
    onDiagnostic: (message) => diagnostics.push(message),
  });
  assert.equal(result, 'utility');
  assert.match(diagnostics[0], /portable-node worker failed.*ENOENT/);
});

test('main delegates both local models to worker processes', async () => {
  const main = await fs.readFile(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');

  assert.match(main, /utilityProcess/);
  assert.match(main, /transcribe-worker\.js/);
  assert.match(main, /minutes-worker\.js/);
  assert.doesNotMatch(main, /@huggingface\/transformers/);
  assert.doesNotMatch(main, /\bpipeline\(/);
});
