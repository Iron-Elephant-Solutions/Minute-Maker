const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');

test('export UI supports formats for minutes and transcripts with restricted result actions', async () => {
  const root = path.join(__dirname, '..', 'src');
  const [main, preload, html, renderer] = await Promise.all([
    fs.readFile(path.join(root, 'main.js'), 'utf8'),
    fs.readFile(path.join(root, 'preload.js'), 'utf8'),
    fs.readFile(path.join(root, 'renderer', 'app.html'), 'utf8'),
    fs.readFile(path.join(root, 'renderer', 'app.js'), 'utf8'),
  ]);

  for (const id of ['minutes-export-format', 'transcript-export-format', 'minutes-export-result', 'transcript-export-result']) {
    assert.match(html, new RegExp(`id="${id}"`));
  }
  assert.match(renderer, /saveMinutesDocument\(\)/);
  assert.match(renderer, /transcriptAutosave\.flush\(\)/);
  assert.match(preload, /exportTranscript/);
  assert.match(preload, /showExportedFile/);
  assert.match(preload, /openExportedFile/);
  assert.match(main, /printToPDF/);
  assert.match(main, /lastExportedPaths\.has/);
  assert.match(main, /showItemInFolder/);
});
