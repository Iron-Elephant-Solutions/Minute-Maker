const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');

test('job status and cancellation are exposed to the renderer', async () => {
  const root = path.join(__dirname, '..', 'src');
  const [main, preload, html, renderer] = await Promise.all([
    fs.readFile(path.join(root, 'main.js'), 'utf8'),
    fs.readFile(path.join(root, 'preload.js'), 'utf8'),
    fs.readFile(path.join(root, 'renderer', 'app.html'), 'utf8'),
    fs.readFile(path.join(root, 'renderer', 'app.js'), 'utf8'),
  ]);

  assert.match(main, /job:current/);
  assert.match(main, /job:cancel/);
  assert.match(preload, /onJobUpdate/);
  assert.match(html, /id="job-bar"/);
  assert.match(html, /id="cancel-job-button"/);
  assert.match(renderer, /currentJob\(\)/);
  assert.doesNotMatch(renderer, /setProgress\([^\n]+, 28\)/);
  assert.doesNotMatch(renderer, /setProgress\([^\n]+, 35\)/);
});
