const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const vm = require('node:vm');
const { clampWindowState } = require('../src/window-state');

test('event menu toggles closed on repeat clicks and closes its neighbors', async () => {
  const renderer = await fs.readFile(path.join(__dirname, '..', 'src', 'renderer', 'app.js'), 'utf8');
  const nodes = [];
  function createElement() {
    const node = {
      dataset: {},
      classList: { toggle() {} },
      children: [],
      listeners: {},
      attributes: {},
      append(...children) { this.children.push(...children); },
      replaceChildren() { this.children = []; },
      setAttribute(name, value) { this.attributes[name] = value; },
      addEventListener(name, callback) { this.listeners[name] = callback; },
    };
    nodes.push(node);
    return node;
  }
  const elements = Object.fromEntries([
    'event-list', 'dashboard-empty', 'dashboard-empty-title', 'dashboard-empty-copy', 'empty-new-event-button',
  ].map((id) => [id, createElement()]));
  const context = {
    elements,
    document: {
      createElement,
      querySelectorAll: (selector) => nodes.filter((node) => `.${node.className}` === selector),
    },
    formatEventDate: () => 'Dec 9, 2026',
    stageLabel: () => 'Draft',
  };
  const renderFunction = renderer.slice(renderer.indexOf('function renderEvents('), renderer.indexOf('async function duplicateEvent('));
  vm.runInNewContext(`${renderFunction}\nrenderEvents([{id: 'one'}, {id: 'two'}], '');`, context);
  const buttons = nodes.filter((node) => node.className === 'event-menu-button');
  const menus = nodes.filter((node) => node.className === 'event-menu');
  const click = (button) => button.listeners.click({ stopPropagation() {} });
  assert.ok(menus.every((menu) => menu.hidden));
  click(buttons[0]);
  assert.equal(menus[0].hidden, false);
  assert.equal(buttons[0].attributes['aria-expanded'], 'true');
  click(buttons[0]);
  assert.equal(menus[0].hidden, true);
  assert.equal(buttons[0].attributes['aria-expanded'], 'false');
  click(buttons[0]);
  click(buttons[1]);
  assert.equal(menus[0].hidden, true);
  assert.equal(menus[1].hidden, false);
});

test('every renderer element is present in the application markup', async () => {
  const root = path.join(__dirname, '..', 'src', 'renderer');
  const [html, renderer] = await Promise.all([
    fs.readFile(path.join(root, 'app.html'), 'utf8'),
    fs.readFile(path.join(root, 'app.js'), 'utf8'),
  ]);
  const collection = renderer.slice(renderer.indexOf('['), renderer.indexOf('].map'));
  const ids = [...collection.matchAll(/'([^']+)'/g)].map((match) => match[1]);
  assert.ok(ids.length > 0);
  for (const id of ids) {
    assert.ok(html.includes(`id="${id}"`), `Missing renderer element: ${id}`);
  }
});

test('model diagnostics are bounded, broadcast, and saved on request', async () => {
  const main = await fs.readFile(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');
  const handlers = {};
  const broadcasts = [];
  const writes = [];
  let selection = { canceled: true };
  const context = {
    modelDiagnostics: [],
    console: { warn() {} },
    BrowserWindow: { getAllWindows: () => [{ isDestroyed: () => false, webContents: { send: (...args) => broadcasts.push(args) } }] },
    ipcMain: { handle: (name, handler) => { handlers[name] = handler; } },
    dialog: { showSaveDialog: async () => selection },
    mainWindow: {},
    fs: { writeFile: async (...args) => writes.push(args) },
  };
  const record = main.slice(main.indexOf('function recordModelDiagnostic('), main.indexOf('function resolvePortableNode('));
  const registration = main.slice(main.indexOf("  ipcMain.handle('diagnostics:get'"), main.indexOf("  ipcMain.handle('auto:complete'"));
  vm.runInNewContext(`${record}\n${registration}`, context);
  await assert.rejects(handlers['diagnostics:save'](), /no model diagnostics/i);
  for (let index = 0; index < 101; index += 1) context.recordModelDiagnostic(`error-${index}`);
  assert.equal(context.modelDiagnostics.length, 100);
  assert.doesNotMatch(handlers['diagnostics:get'](), /error-0(?:\n|$)/);
  assert.match(handlers['diagnostics:get'](), /error-100/);
  assert.equal(broadcasts.at(-1)[0], 'diagnostics:update');
  assert.equal(await handlers['diagnostics:save'](), false);
  assert.equal(writes.length, 0);
  selection = { canceled: false, filePath: '/chosen/diagnostics.txt' };
  assert.equal(await handlers['diagnostics:save'](), true);
  assert.equal(writes[0][0], selection.filePath);
  assert.match(writes[0][1], /error-100/);
  context.recordModelDiagnostic('x'.repeat(32001));
  assert.match(context.modelDiagnostics.at(-1), /\[Diagnostic truncated\]/);
});

test('settings diagnostics update and report save results', async () => {
  const renderer = await fs.readFile(path.join(__dirname, '..', 'src', 'renderer', 'app.js'), 'utf8');
  const diagnosticFunctions = renderer.slice(renderer.indexOf('function renderDiagnostics('), renderer.indexOf('async function loadSettings('));
  const feedback = { textContent: '', classList: { toggle() {}, remove() {}, add() {} } };
  const elements = {
    'diagnostics-log': { value: '' },
    'save-diagnostics-button': { disabled: false },
    'diagnostics-feedback': feedback,
  };
  let save = async () => true;
  const context = { elements, window: { torMinutes: { saveDiagnostics: () => save() } } };
  vm.runInNewContext(diagnosticFunctions, context);
  context.renderDiagnostics('worker failed');
  assert.equal(elements['diagnostics-log'].value, 'worker failed');
  assert.equal(elements['save-diagnostics-button'].disabled, false);
  await context.saveDiagnostics();
  assert.equal(feedback.textContent, 'Diagnostics saved.');
  save = async () => { throw new Error('Permission denied'); };
  await context.saveDiagnostics();
  assert.equal(feedback.textContent, 'Permission denied');
  context.renderDiagnostics('');
  assert.equal(elements['save-diagnostics-button'].disabled, true);
});

test('workflow UI exposes reachable steps, agenda skip, find/replace, playback, and auto-dismissing feedback', async () => {
  const root = path.join(__dirname, '..', 'src');
  const [html, renderer, main] = await Promise.all([
    fs.readFile(path.join(root, 'renderer', 'app.html'), 'utf8'),
    fs.readFile(path.join(root, 'renderer', 'app.js'), 'utf8'),
    fs.readFile(path.join(root, 'main.js'), 'utf8'),
  ]);

  assert.match(html, /skip-agenda-button/);
  assert.match(html, /transcript-find-input/);
  assert.match(html, /transcript-replace-input/);
  assert.match(html, /workflow-feedback-close/);
  assert.match(renderer, /aria-current/);
  assert.match(renderer, /maxReachedStep/);
  assert.match(renderer, /playAudioAt/);
  assert.match(main, /audio:url/);
  assert.match(main, /show: false/);
  assert.match(main, /ready-to-show/);
  assert.match(main, /return \{ whisper, minutes, ready: whisper \}/);
  assert.match(main, /events:duplicate/);
  assert.match(main, /events:delete/);
  assert.match(renderer, /document\.createElement\('article'\)/);
  assert.match(renderer, /feedbackTimer = setTimeout\(hideFeedback, isError \? 8000 : 4000\)/);
});

test('Minute Maker branding uses the minute-maker data identity', async () => {
  const root = path.join(__dirname, '..', 'src');
  const [html, main] = await Promise.all([
    fs.readFile(path.join(root, 'renderer', 'app.html'), 'utf8'),
    fs.readFile(path.join(root, 'main.js'), 'utf8'),
  ]);
  assert.match(html, /<title>Minute Maker<\/title>/);
  assert.match(main, /title: 'Minute Maker'/);
  assert.match(main, /app\.setName\('minute-maker'\)/);
  assert.match(main, /userDataPath = path\.join\(app\.getPath\('appData'\), 'minute-maker'\)/);
  assert.match(main, /mkdirSync\(userDataPath, \{ recursive: true \}\)/);
  assert.match(main, /app\.setPath\('userData', userDataPath\)/);
  assert.match(main, /applicationName: 'Minute Maker'/);
});

test('window state is clamped to positive usable bounds', () => {
  assert.deepEqual(clampWindowState({ x: -10, y: 0, width: 300, height: 200 }), {
    x: 0,
    y: 0,
    width: 760,
    height: 620,
  });
});

test('Auto Mode reports skipped email separately from successful exports', async () => {
  const renderer = await fs.readFile(path.join(__dirname, '..', 'src', 'renderer', 'app.js'), 'utf8');
  const completion = renderer.slice(renderer.indexOf('async function runAutoModeCompletion('), renderer.indexOf('async function exportCurrentMinutes('));
  const messages = [];
  let result = { fileCount: 2, emailed: false, emailError: 'Email skipped. Enter the SMTP password in Settings.' };
  const context = {
    currentEvent: { id: 'one' },
    elements: { 'minutes-editor': { innerHTML: '<p>Minutes</p>' } },
    window: { torMinutes: { completeAutoMode: async () => result } },
    showFeedback: (message, isError) => messages.push({ message, isError }),
  };
  const complete = vm.runInNewContext(`${completion}\nrunAutoModeCompletion`, context);
  await complete();
  assert.match(messages.pop().message, /exports completed.*Email skipped/);
  result = { fileCount: 2, emailed: true };
  await complete();
  assert.match(messages.pop().message, /email sent/);
  result = { fileCount: 2, emailed: false };
  await complete();
  assert.match(messages.pop().message, /No email was sent/);
});

test('Auto Mode exports before reporting unavailable email credentials', async () => {
  const main = await fs.readFile(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');
  const registration = main.slice(main.indexOf("  ipcMain.handle('auto:complete'"), main.indexOf("  ipcMain.handle('setup:status'"));
  let handler;
  let exportsCreated = 0;
  let emailsSent = 0;
  let settings = { formats: ['pdf'], credentialIssue: 'Credentials unavailable', sessionOnly: false };
  const context = {
    ipcMain: { handle: (_channel, callback) => { handler = callback; } },
    eventStore: { get: () => ({ name: 'Meeting' }) },
    getSettings: async () => settings,
    exportAutoModeFiles: async () => { exportsCreated += 1; return ['export']; },
    createSmtpTransport: () => ({ sendMail: async () => { emailsSent += 1; } }),
  };
  vm.runInNewContext(registration, context);
  const skipped = await handler(null, 'one', '<p>Minutes</p>');
  assert.equal(exportsCreated, 1);
  assert.equal(skipped.emailed, false);
  assert.match(skipped.emailError, /Email skipped/);
  assert.equal(emailsSent, 0);
  settings = { host: 'smtp.example.test', recipient: 'recipient@example.test', password: 'session', credentialIssue: 'Session only', sessionOnly: true };
  const delivered = await handler(null, 'one', '<p>Minutes</p>');
  assert.equal(delivered.emailed, true);
  assert.equal(emailsSent, 1);
});