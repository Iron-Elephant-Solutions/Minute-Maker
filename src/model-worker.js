const { spawn } = require('node:child_process');
const path = require('node:path');
const { parseWorkerMessage } = require('./minutes-worker-protocol');

function runModelWorker({
  modulePath,
  request,
  onProgress = () => {},
  signal,
  utilityProcess,
  serviceName,
  onWorker = () => {},
  onDiagnostic = (message) => console.warn(message),
  allowFallback = true,
  nodeFallbackPath,
  preferPortableNode = false,
}) {
  const modes = preferPortableNode && nodeFallbackPath
    ? ['portable-node', 'utility', 'electron-node']
    : ['utility', 'electron-node', ...(nodeFallbackPath ? ['portable-node'] : [])];

  function runWorker(index) {
    const mode = modes[index];
    return new Promise((resolve, reject) => {
      let child;
      let stderr = '';
      let stdout = '';
      let settled = false;
      let workerError;
      let lastStage;
      const fallback = allowFallback && index + 1 < modes.length;

      function finish(error, value) {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', abort);
        child?.kill();
        if (error) reject(error);
        else resolve(value);
      }

      function abort() {
        child?.kill();
      }

      function handleMessage(message) {
        if (!message) return;
        if (message.type === 'progress') onProgress(message.payload);
        if (message.type === 'result') finish(undefined, message.result ?? message.markdown);
        if (message.type === 'ready') finish(undefined, message.result ?? true);
        if (message.type === 'error') workerError = new Error(message.message);
        if (message.type === 'stage' && typeof message.stage === 'string') lastStage = message.stage;
      }

      function reportFailure(error, code, exitSignal) {
        const exit = code == null ? '' : ` (exit code ${code})`;
        const termination = exitSignal ? ` (signal ${exitSignal})` : '';
        const stage = lastStage ? ` [stage: ${lastStage}]` : '';
        const details = stderr.trim() ? `\n${stderr.trim()}` : '';
        onDiagnostic(`[${serviceName || 'Model worker'}] ${mode} worker failed${exit}${termination}${stage}: ${error.message}${details}`);
      }

      function handleExit(code, exitSignal) {
        onWorker(child, false);
        if (settled) return;
        signal?.removeEventListener('abort', abort);
        if (signal?.aborted) {
          reject(new DOMException('The job was cancelled.', 'AbortError'));
          return;
        }
        const error = workerError || new Error(
          stderr.trim().split('\n').at(-1) || (exitSignal
            ? `Model worker terminated by signal ${exitSignal}.`
            : `Model worker exited with code ${code}.`),
        );
        reportFailure(error, code, exitSignal);
        if (fallback) {
          runWorker(index + 1).then(resolve, reject);
          return;
        }
        reject(error);
      }

      try {
        if (mode === 'utility') {
          child = utilityProcess.fork(modulePath, [], {
            cwd: process.cwd(),
            env: process.env,
            serviceName,
            stdio: ['ignore', 'pipe', 'pipe'],
          });
          child.stdout?.on('data', (chunk) => { stdout += chunk.toString(); });
          child.on('message', handleMessage);
          child.once('spawn', () => child.postMessage(request));
        } else {
          const executable = mode === 'portable-node' ? nodeFallbackPath : process.execPath;
          const fallbackModulePath = modulePath.replace(`${path.sep}app.asar${path.sep}`, `${path.sep}app.asar.unpacked${path.sep}`);
          child = spawn(executable, [fallbackModulePath], {
            env: mode === 'portable-node'
              ? process.env
              : { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
            stdio: ['pipe', 'pipe', 'pipe'],
          });
          child.stdout.on('data', (chunk) => {
            stdout += chunk.toString();
            const lines = stdout.split('\n');
            stdout = lines.pop();
            for (const line of lines) {
              if (line.trim()) handleMessage(parseWorkerMessage(line));
            }
          });
          child.once('spawn', () => child.stdin.end(JSON.stringify(request)));
        }
      } catch (error) {
        reportFailure(error);
        if (fallback) {
          runWorker(index + 1).then(resolve, reject);
        } else {
          reject(error);
        }
        return;
      }

      child.stderr?.on('data', (chunk) => { stderr += chunk.toString(); });
      child.once(mode === 'utility' ? 'exit' : 'close', handleExit);
      child.on('error', (error, location, report) => {
        if (typeof error === 'string') {
          workerError = new Error(`${error}${location ? ` at ${location}` : ''}${report ? `\n${report}` : ''}`);
        } else {
          workerError = error;
        }
      });
      onWorker(child, true);
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort();
    });
  }

  return runWorker(0);
}

module.exports = { runModelWorker };
