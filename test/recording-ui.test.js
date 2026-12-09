const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const vm = require('node:vm');

test('minutes review appears only after generation and remains available after a failed regeneration', async () => {
  const renderer = await fs.readFile(path.join(__dirname, '..', 'src', 'renderer', 'app.js'), 'utf8');
  const ids = [
    'minutes-panel', 'minutes-progress', 'minutes-progress-message', 'minutes-progress-bar',
    'regenerate-minutes-button', 'minutes-editor', 'transcript-editor', 'wizard-view',
    'draft-label', 'export-minutes-button',
  ];
  const elements = Object.fromEntries(ids.map((id) => [id, {
    classList: new Set(), value: 'Transcript', innerHTML: '',
  }]));
  for (const element of Object.values(elements)) {
    element.classList.remove = element.classList.delete.bind(element.classList);
    element.classList.contains = element.classList.has.bind(element.classList);
  }
  let complete;
  let fail;
  const context = {
    elements,
    currentEvent: { id: 'test', transcript_approved: 1, output_directory: '/test' },
    savedMinutesHtml: '',
    unsubscribeMinutesProgress: undefined,
    window: { torMinutes: {
      onMinutesProgress: () => () => {},
      generateMinutes: () => new Promise((resolve, reject) => { complete = resolve; fail = reject; }),
    } },
    getEventDetails: () => ({}),
    updateMinutesDirtyState() {},
    showFeedback() {},
  };
  const generate = renderer.slice(renderer.indexOf('async function generateMinutes('), renderer.indexOf('async function runAutoModeCompletion('));
  vm.runInNewContext(generate, context);
  const panel = elements['minutes-panel'].classList;
  const firstAttempt = context.generateMinutes();
  assert.equal(panel.has('is-processing'), true);
  assert.equal(panel.has('is-reviewing'), false);
  fail(new Error('Generation failed'));
  assert.equal(await firstAttempt, false);
  assert.equal(panel.has('is-processing'), false);
  assert.equal(panel.has('is-reviewing'), false);

  const retry = context.generateMinutes();
  complete({ html: '<p>Draft</p>' });
  assert.equal(await retry, true);
  assert.equal(panel.has('is-processing'), false);
  assert.equal(panel.has('is-reviewing'), true);
  assert.equal(elements['minutes-editor'].innerHTML, '<p>Draft</p>');

  const regeneration = context.generateMinutes();
  assert.equal(panel.has('is-processing'), true);
  fail(Object.assign(new Error('Cancelled'), { name: 'AbortError' }));
  assert.equal(await regeneration, false);
  assert.equal(panel.has('is-processing'), false);
  assert.equal(panel.has('is-reviewing'), true);
  assert.equal(elements['minutes-editor'].innerHTML, '<p>Draft</p>');
});

test('recording selection supports audio formats and dropped file paths', async () => {
  const root = path.join(__dirname, '..', 'src');
  const [main, preload, html, renderer] = await Promise.all([
    fs.readFile(path.join(root, 'main.js'), 'utf8'),
    fs.readFile(path.join(root, 'preload.js'), 'utf8'),
    fs.readFile(path.join(root, 'renderer', 'app.html'), 'utf8'),
    fs.readFile(path.join(root, 'renderer', 'app.js'), 'utf8'),
  ]);

  for (const extension of ['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus', 'wma']) {
    assert.match(main, new RegExp(`['"]${extension}['"]`));
    assert.match(html, new RegExp(extension, 'i'));
  }
  assert.match(main, /Choose a recording/);
  assert.match(preload, /getPathForFile: \(file\) => webUtils\.getPathForFile\(file\)/);
  assert.match(renderer, /addEventListener\('drop'/);
  assert.match(renderer, /Needs recording/);
  assert.doesNotMatch(html, /Add the meeting video|Choose meeting video/);
});
