const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');

test('wizard stage scroll target is collected by id', async () => {
  const html = await fs.readFile(path.join(__dirname, '..', 'src', 'renderer', 'app.html'), 'utf8');
  const script = await fs.readFile(path.join(__dirname, '..', 'src', 'renderer', 'app.js'), 'utf8');

  assert.match(html, /class="wizard-stage"[^>]*id="wizard-stage"|id="wizard-stage"[^>]*class="wizard-stage"/);
  assert.match(script, /['"]wizard-stage['"]/);
});
