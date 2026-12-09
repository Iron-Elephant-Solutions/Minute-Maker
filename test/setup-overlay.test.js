const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');

test('setup overlay starts hidden and opens only when models are missing', async () => {
  const html = await fs.readFile(path.join(__dirname, '..', 'src', 'renderer', 'app.html'), 'utf8');
  const script = await fs.readFile(path.join(__dirname, '..', 'src', 'renderer', 'app.js'), 'utf8');

  assert.match(html, /id="setup-overlay"[^>]*class="setup-overlay is-hidden"|class="setup-overlay is-hidden"[^>]*id="setup-overlay"/);
  assert.match(script, /if \(status\.ready\) \{[\s\S]*?\} else \{[\s\S]*?setup-overlay[^}]*remove\('is-hidden'\)/);
});
