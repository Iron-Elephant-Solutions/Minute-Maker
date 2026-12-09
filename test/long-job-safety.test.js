const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');

test('long jobs integrate OS progress, notifications, sleep prevention, and quit prompts', async () => {
  const main = await fs.readFile(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');

  assert.match(main, /setAppUserModelId\('com\.minutemaker\.desktop'\)/);
  assert.match(main, /Notification\.isSupported\(\)/);
  assert.match(main, /setProgressBar/);
  assert.match(main, /powerSaveBlocker\.start\('prevent-app-suspension'\)/);
  assert.match(main, /showMessageBox/);
  assert.match(main, /flashFrame\(true\)/);
});
