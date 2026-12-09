const { app, BrowserWindow, dialog, ipcMain, Menu, Notification, powerSaveBlocker, safeStorage, shell, utilityProcess } = require('electron');
const path = require('node:path');
const { mkdirSync } = require('node:fs');
const fs = require('node:fs/promises');
const { pathToFileURL } = require('node:url');
const { loadWindowState, saveWindowState } = require('./window-state');
const { extractAgendaText } = require('./agenda-extractor');
const { extractAudio } = require('./audio');
const { resolveOutputDirectory, saveMinutes, saveTranscript } = require('./transcript');
const { exportMinutes, printDocumentHtml } = require('./exporter');
const { markdownToHtml } = require('./minutes');
const { EventStore } = require('./event-store');
const { createSettingsManager } = require('./settings-store');
const { JobManager } = require('./jobs');
const { runModelWorker } = require('./model-worker');
const { buildAudioBlocks } = require('./transcription-plan');
const nodemailer = require('nodemailer');

const activeModelWorkers = new Set();
const modelDiagnostics = [];
const lastExportedPaths = new Set();
const jobManager = new JobManager(handleJobUpdate);
let eventStore;
let settingsManager;
let mainWindow;
let powerSaveBlockerId;
let quitPromptOpen = false;
let forceQuit = false;

app.setName('minute-maker');
const userDataPath = path.join(app.getPath('appData'), 'minute-maker');
mkdirSync(userDataPath, { recursive: true });
app.setPath('userData', userDataPath);
app.setAboutPanelOptions({ applicationName: 'Minute Maker' });
if (process.platform === 'win32') app.setAppUserModelId('com.minutemaker.desktop');

function createWindow(windowState) {
  const window = new BrowserWindow({
    ...windowState,
    minWidth: 760,
    minHeight: 620,
    show: false,
    title: 'Minute Maker',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  window.on('close', (event) => {
    confirmQuitDuringJob(event);
    void saveWindowState(path.join(app.getPath('userData'), 'window-state.json'), window.getBounds());
  });
  window.once('ready-to-show', () => window.show());
  window.loadFile(path.join(__dirname, 'renderer', 'app.html'));
  mainWindow = window;
  return window;
}

function handleJobUpdate(job) {
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed()) continue;
    window.webContents.send('job:update', job);
    window.setProgressBar(job
      ? (Number.isFinite(job.percent) ? job.percent / 100 : 2)
      : -1);
  }

  if (job && powerSaveBlockerId === undefined) {
    powerSaveBlockerId = powerSaveBlocker.start('prevent-app-suspension');
  } else if (!job && powerSaveBlockerId !== undefined) {
    powerSaveBlocker.stop(powerSaveBlockerId);
    powerSaveBlockerId = undefined;
  }
}

function startTrackedJob(details, operation) {
  const promise = jobManager.start(details, operation);
  const label = details.kind === 'minutes' ? 'Minutes' : 'Transcript';
  return promise.then((result) => {
    notifyApp(`${label} ready`, details.kind === 'minutes'
      ? 'The minutes draft is ready for review.'
      : 'The transcript is ready for review.', details.eventId);
    return result;
  }, (error) => {
    if (error?.name !== 'AbortError') {
      notifyApp(`${label} failed`, error.message || `${label} processing failed.`, details.eventId);
    }
    throw error;
  });
}

function notifyApp(title, body, eventId = null) {
  const window = mainWindow;
  if (window && !window.isDestroyed() && !window.isFocused()) window.flashFrame(true);
  if (!Notification.isSupported()) return;
  const notification = new Notification({ title, body });
  notification.on('click', () => {
    if (!window || window.isDestroyed()) return;
    window.show();
    window.focus();
    if (eventId) window.webContents.send('event:open', eventId);
  });
  notification.show();
}

async function confirmQuitDuringJob(event) {
  if (forceQuit || !jobManager.current()) return;
  event.preventDefault();
  if (quitPromptOpen) return;
  quitPromptOpen = true;
  try {
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      title: 'Work is still running',
      message: 'A transcript or minutes job is still running.',
      detail: 'Keep the app open to finish the job, or cancel it and quit.',
      buttons: ['Keep working', 'Cancel job and quit'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    if (response === 1) {
      forceQuit = true;
      jobManager.cancel();
      for (const worker of activeModelWorkers) worker.kill();
      app.quit();
    }
  } finally {
    quitPromptOpen = false;
  }
}

function trackWorker(worker, active) {
  if (active) activeModelWorkers.add(worker);
  else activeModelWorkers.delete(worker);
}

function recordModelDiagnostic(message) {
  console.warn(message);
  const truncated = message.length > 32000 ? `${message.slice(0, 32000)}\n[Diagnostic truncated]` : message;
  modelDiagnostics.push(`${new Date().toISOString()} ${truncated}`);
  if (modelDiagnostics.length > 100) modelDiagnostics.shift();
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send('diagnostics:update', modelDiagnostics.join('\n\n'));
  }
}

function resolvePortableNode() {
  try {
    const packageDirectory = path.dirname(require.resolve('node/package.json'))
      .replace(`${path.sep}app.asar${path.sep}`, `${path.sep}app.asar.unpacked${path.sep}`);
    return path.join(packageDirectory, 'bin', process.platform === 'win32' ? 'node.exe' : 'node');
  } catch {
    return undefined;
  }
}

function generateMinutesInWorker(transcript, event, outputDirectory, cacheDir, onProgress, signal) {
  return runModelWorker({
    modulePath: path.join(__dirname, 'minutes-worker.js'),
    request: { cacheDir, transcript, event, outputDirectory },
    onProgress,
    signal,
    utilityProcess,
    serviceName: 'Minute Maker AI',
    onWorker: trackWorker,
    onDiagnostic: recordModelDiagnostic,
    nodeFallbackPath: resolvePortableNode(),
    preferPortableNode: process.platform === 'darwin',
  });
}

function prepareMinutesModel(cacheDir, onProgress) {
  return runModelWorker({
    modulePath: path.join(__dirname, 'minutes-worker.js'),
    request: { cacheDir, probe: true },
    onProgress,
    utilityProcess,
    serviceName: 'Minute Maker AI',
    onWorker: trackWorker,
    onDiagnostic: recordModelDiagnostic,
    nodeFallbackPath: resolvePortableNode(),
    preferPortableNode: process.platform === 'darwin',
  });
}

function prepareTranscriber(cacheDir, onProgress) {
  return runModelWorker({
    modulePath: path.join(__dirname, 'transcribe-worker.js'),
    request: { cacheDir, probe: true },
    onProgress,
    utilityProcess,
    serviceName: 'Minute Maker Transcription',
    onWorker: trackWorker,
    onDiagnostic: recordModelDiagnostic,
  });
}

function transcribeInWorker(request, cacheDir, onProgress, signal) {
  return runModelWorker({
    modulePath: path.join(__dirname, 'transcribe-worker.js'),
    request: { cacheDir, ...request },
    onProgress,
    signal,
    utilityProcess,
    serviceName: 'Minute Maker Transcription',
    onWorker: trackWorker,
    onDiagnostic: recordModelDiagnostic,
  });
}

async function hasFiles(paths) {
  try {
    await Promise.all(paths.map((filePath) => fs.access(filePath)));
    return true;
  } catch {
    return false;
  }
}

async function getSetupStatus() {
  const modelsDirectory = path.join(app.getPath('userData'), 'models');
  const whisperDirectory = path.join(modelsDirectory, 'Xenova', 'whisper-tiny.en');
  const minutesDirectory = path.join(modelsDirectory, 'onnx-community', 'Qwen2.5-1.5B-Instruct');
  const [whisper, minutes] = await Promise.all([
    hasFiles([
      path.join(whisperDirectory, 'config.json'),
      path.join(whisperDirectory, 'tokenizer.json'),
      path.join(whisperDirectory, 'onnx', 'encoder_model_quantized.onnx'),
      path.join(whisperDirectory, 'onnx', 'decoder_model_merged_quantized.onnx'),
    ]),
    hasFiles([
      path.join(minutesDirectory, 'config.json'),
      path.join(minutesDirectory, 'tokenizer.json'),
      path.join(minutesDirectory, 'onnx', 'model_q4.onnx'),
    ]),
  ]);
  return { whisper, minutes, ready: whisper };
}

const EXPORT_FORMATS = {
  docx: { label: 'Word document', extension: 'docx' },
  pdf: { label: 'PDF document', extension: 'pdf' },
  txt: { label: 'Plain text', extension: 'txt' },
};

async function getSettings() {
  return settingsManager.load();
}

async function saveSettings(settings, options) {
  return settingsManager.save(settings, options);
}

function createSmtpTransport(settings) {
  if (!settings.host || !settings.recipient) throw new Error('Enter the recipient email and SMTP host first.');
  const auth = settings.username || settings.password
    ? { user: settings.username, pass: settings.password }
    : undefined;
  return nodemailer.createTransport({
    host: settings.host,
    port: settings.port,
    secure: settings.security === 'ssl',
    requireTLS: settings.security === 'tls',
    auth,
  });
}

async function sendTestEmail(settings) {
  const transport = createSmtpTransport(settings);
  await transport.sendMail({
    from: settings.username || settings.recipient,
    to: settings.recipient,
    subject: 'Minute Maker SMTP test',
    text: 'Your Minute Maker SMTP settings are working.',
  });
  return true;
}

async function exportAutoModeFiles(event, minutesHtml, settings) {
  const outputDirectory = resolveOutputDirectory(
    path.join(app.getPath('userData'), 'transcriptions'),
    event.output_directory,
  );
  await fs.mkdir(outputDirectory, { recursive: true });
  const safeName = event.name.replace(/[<>:"/\\|?*\u0000-\u001F]/g, '-').trim() || 'Meeting Minutes';
  const attachments = [];
  for (const format of settings.formats) {
    const extension = format === 'docx' ? 'docx' : format;
    const filePath = path.join(outputDirectory, `${safeName}-Minutes.${extension}`);
    if (format === 'pdf') await exportPdfWithChromium(filePath, minutesHtml, safeName);
    else await exportMinutes(filePath, minutesHtml, { title: safeName });
    attachments.push({ filename: path.basename(filePath), path: filePath });
  }
  if (event.transcript) {
    const transcriptPath = path.join(outputDirectory, `${safeName}-Transcript.txt`);
    await fs.writeFile(transcriptPath, event.transcript, 'utf8');
    attachments.push({ filename: path.basename(transcriptPath), path: transcriptPath });
  }
  return attachments;
}

async function exportDocument({ html, eventName, format, kind }) {
  const selected = EXPORT_FORMATS[format];
  if (!selected) throw new Error('Choose Word, PDF, or text.');
  const safeName = typeof eventName === 'string'
    ? eventName.replace(/[<>:"/\\|?*\u0000-\u001F]/g, '-').trim()
    : '';
  const suffix = kind === 'transcript' ? 'Transcript' : 'Minutes';
  const { canceled, filePath: selectedPath } = await dialog.showSaveDialog({
    title: `Export ${kind}`,
    defaultPath: `${safeName || suffix}-${suffix}.${selected.extension}`,
    filters: [{ name: selected.label, extensions: [selected.extension] }],
  });
  if (canceled || !selectedPath) return null;
  const filePath = path.extname(selectedPath).toLowerCase() === `.${selected.extension}`
    ? selectedPath
    : `${selectedPath}.${selected.extension}`;

  if (format === 'pdf') await exportPdfWithChromium(filePath, html, safeName || suffix);
  else await exportMinutes(filePath, html, { title: safeName || suffix });
  lastExportedPaths.add(filePath);
  return { filePath, format };
}

function requireLastExport(filePath) {
  if (typeof filePath !== 'string' || !lastExportedPaths.has(filePath)) {
    throw new Error('That exported file is no longer available.');
  }
}

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

async function exportPdfWithChromium(filePath, html, title) {
  const tempDirectory = path.join(app.getPath('temp'), 'minute-maker-print');
  await fs.mkdir(tempDirectory, { recursive: true });
  const htmlPath = path.join(tempDirectory, `${Date.now()}-${Math.random().toString(16).slice(2)}.html`);
  const printWindow = new BrowserWindow({
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  try {
    await fs.writeFile(htmlPath, printDocumentHtml(html, title), 'utf8');
    await printWindow.loadFile(htmlPath);
    const pdf = await printWindow.webContents.printToPDF({
      pageSize: 'Letter',
      printBackground: true,
      displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate: '<div style="font-size:9px;color:#68736e;width:100%;text-align:center;">Page <span class="pageNumber"></span> of <span class="totalPages"></span></div>',
      margins: { top: 0.65, bottom: 0.75, left: 0.7, right: 0.7 },
    });
    await fs.writeFile(filePath, pdf);
  } finally {
    if (!printWindow.isDestroyed()) printWindow.destroy();
    await fs.rm(htmlPath, { force: true });
  }
}

function makeOutputDirectory(eventName) {
  const safeName = eventName.replace(/[^a-z0-9._-]+/gi, '-').replace(/^-+|-+$/g, '') || 'event';
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  return path.join(app.getPath('userData'), 'transcriptions', `${safeName}-${stamp}`);
}

app.whenReady().then(async () => {
  if (process.platform === 'darwin') {
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { label: 'Minute Maker', submenu: [
        { role: 'about', label: 'About Minute Maker' },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide', label: 'Hide Minute Maker' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit', label: 'Quit Minute Maker' },
      ] },
      { role: 'fileMenu' },
      { role: 'editMenu' },
      { role: 'viewMenu' },
      { role: 'windowMenu' },
    ]));
  }
  eventStore = new EventStore(path.join(app.getPath('userData'), 'events.sqlite'));
  settingsManager = createSettingsManager(
    path.join(app.getPath('userData'), 'settings.json'),
    path.join(app.getPath('userData'), 'settings-preferences.json'),
    safeStorage,
  );
  const windowState = await loadWindowState(path.join(app.getPath('userData'), 'window-state.json'));

  ipcMain.handle('events:list', (_event, options) => eventStore.list(options ?? {}));
  ipcMain.handle('events:count', () => eventStore.count());
  ipcMain.handle('job:current', () => jobManager.current());
  ipcMain.handle('job:cancel', () => jobManager.cancel());
  ipcMain.handle('events:get', (_event, eventId) => eventStore.get(eventId));
  ipcMain.handle('events:duplicate', async (_event, eventId) => {
    const source = eventStore.get(eventId);
    if (!source) throw new Error('Event not found.');
    const outputDirectory = makeOutputDirectory(`${source.name} copy`);
    await fs.mkdir(outputDirectory, { recursive: true });
    return eventStore.duplicate(eventId, { name: `${source.name} copy`, outputDirectory });
  });
  ipcMain.handle('events:delete', async (_event, eventId) => {
    const event = eventStore.get(eventId);
    if (!event) throw new Error('Event not found.');
    const outputDirectory = resolveOutputDirectory(
      path.join(app.getPath('userData'), 'transcriptions'),
      event.output_directory,
    );
    await fs.rm(outputDirectory, { recursive: true, force: true });
    eventStore.delete(eventId);
    return true;
  });
  ipcMain.handle('events:skip-agenda', (_event, eventId) => eventStore.skipAgenda(eventId));
  ipcMain.handle('events:create', async (_event, eventDetails) => {
    if (!eventDetails?.name?.trim()) throw new Error('Enter an event name.');
    if (!eventDetails.occurredAt) throw new Error('Enter the event date and time.');
    const outputDirectory = makeOutputDirectory(eventDetails.name.trim());
    await fs.mkdir(outputDirectory, { recursive: true });
    return eventStore.create({
      ...eventDetails,
      outputDirectory,
      workflowStage: 'agenda',
    });
  });
  ipcMain.handle('events:update-details', (_event, eventId, eventDetails) => {
    const storedEvent = eventStore.get(eventId);
    if (!storedEvent) throw new Error('Event not found.');
    return eventStore.updateDetails(storedEvent.output_directory, eventDetails);
  });
  ipcMain.handle('agenda:select', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog({
      title: 'Choose the agenda PDF',
      properties: ['openFile'],
      filters: [{ name: 'PDF documents', extensions: ['pdf'] }],
    });
    return canceled ? null : filePaths[0];
  });
  ipcMain.handle('agenda:extract', async (event, agendaPath) => {
    if (typeof agendaPath !== 'string' || !path.isAbsolute(agendaPath)) throw new Error('Choose a PDF agenda.');
    return extractAgendaText(
      agendaPath,
      (progress) => event.sender.send('agenda:progress', progress),
      { cachePath: path.join(app.getPath('userData'), 'ocr-cache') },
    );
  });
  ipcMain.handle('agenda:save', (_event, eventId, agenda, agendaPath) => {
    const storedEvent = eventStore.get(eventId);
    if (!storedEvent) throw new Error('Event not found.');
    if (typeof agenda !== 'string' || !agenda.trim()) throw new Error('Review and save agenda text first.');
    return eventStore.updateAgenda(storedEvent.output_directory, agenda.trim(), agendaPath || null);
  });
  ipcMain.handle('transcript:approve', (_event, eventId) => {
    const storedEvent = eventStore.get(eventId);
    if (!storedEvent) throw new Error('Event not found.');
    if (!storedEvent.transcript.trim()) throw new Error('There is no transcript to approve.');
    return eventStore.approveTranscript(storedEvent.output_directory);
  });
  ipcMain.handle('settings:get', () => getSettings());
  ipcMain.handle('settings:save', (_event, settings, options) => saveSettings(settings, options));
  ipcMain.handle('settings:test-email', (_event, settings) => sendTestEmail(settings));
  ipcMain.handle('diagnostics:get', () => modelDiagnostics.join('\n\n'));
  ipcMain.handle('diagnostics:save', async () => {
    if (!modelDiagnostics.length) throw new Error('There are no model diagnostics to save.');
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: 'Save model diagnostics',
      defaultPath: 'minute-maker-diagnostics.txt',
      filters: [{ name: 'Text files', extensions: ['txt'] }],
    });
    if (canceled || !filePath) return false;
    await fs.writeFile(filePath, `${modelDiagnostics.join('\n\n')}\n`, 'utf8');
    return true;
  });
  ipcMain.handle('auto:complete', async (_event, eventId, minutesHtml) => {
    const storedEvent = eventStore.get(eventId);
    if (!storedEvent) throw new Error('Event not found.');
    const settings = await getSettings();
    const attachments = await exportAutoModeFiles(storedEvent, minutesHtml, settings);
    if (settings.credentialIssue && !settings.sessionOnly) {
      return { fileCount: attachments.length, emailed: false, emailError: 'Email skipped. Check SMTP settings in Settings.' };
    }
    if (settings.host && settings.recipient) {
      const transport = createSmtpTransport(settings);
      await transport.sendMail({
        from: settings.username || settings.recipient,
        to: settings.recipient,
        subject: `Minute Maker ready: ${storedEvent.name}`,
        text: `The transcript and minutes are complete for ${storedEvent.name}.`,
        attachments,
      });
    }
    return { fileCount: attachments.length, emailed: Boolean(settings.host && settings.recipient) };
  });
  ipcMain.handle('setup:status', () => getSetupStatus());
  ipcMain.handle('setup:download', async (event) => {
    const sendProgress = (progress) => event.sender.send('setup:progress', progress);
    const status = await getSetupStatus();
    if (!status.whisper) {
      sendProgress({ stage: 'whisper', message: 'Downloading Whisper...' });
      await prepareTranscriber(path.join(app.getPath('userData'), 'models'), sendProgress);
    }
    if (!status.minutes) {
      sendProgress({ stage: 'minutes-model', message: 'Downloading the local minutes model...' });
      await prepareMinutesModel(path.join(app.getPath('userData'), 'models'), sendProgress);
    }
    const finishedStatus = await getSetupStatus();
    if (finishedStatus.whisper) notifyApp('Whisper ready', 'Minute Maker is ready to transcribe meetings.');
    return finishedStatus;
  });

  ipcMain.handle('video:select', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog({
      title: 'Choose a recording',
      properties: ['openFile'],
      filters: [
        {
          name: 'Recordings',
          extensions: ['mp4', 'mov', 'mkv', 'avi', 'webm', 'm4v', 'wmv', 'mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'opus', 'wma'],
        },
        { name: 'All files', extensions: ['*'] },
      ],
    });
    return canceled ? null : filePaths[0];
  });

  ipcMain.handle('video:transcribe', async (event, eventId, videoPath, keepAudio) => {
    if (typeof videoPath !== 'string' || !path.isAbsolute(videoPath)) {
      throw new Error('Choose a valid recording file first.');
    }
    const storedEvent = eventStore.get(eventId);
    if (!storedEvent) throw new Error('Event not found.');
    const outputDirectory = storedEvent.output_directory;

    return startTrackedJob({ eventId, kind: 'transcription' }, async ({ signal, update }) => {
      await fs.mkdir(outputDirectory, { recursive: true });
      const report = (progress) => {
        update({ ...progress, etaSeconds: undefined });
        event.sender.send('transcription:progress', progress);
      };
      report({ stage: 'audio', message: 'Extracting 16 kHz mono audio...' });

      const extraction = await extractAudio(videoPath, outputDirectory, (progress) => {
        report({
          stage: 'audio',
          percent: progress.percent,
          message: `Extracting audio at ${progress.time}...`,
        });
      }, signal);
      signal.throwIfAborted();
      const sourceStat = await fs.stat(videoPath);
      const blocks = buildAudioBlocks(extraction.durationSeconds, extraction.silences);

      report({ stage: 'model', message: 'Loading Whisper...' });
      const { transcript, chunks } = await transcribeInWorker({
        audioPath: extraction.audioPath,
        outputDirectory,
        durationSeconds: extraction.durationSeconds,
        blocks,
        source: {
          path: videoPath,
          size: sourceStat.size,
          modifiedMs: sourceStat.mtimeMs,
        },
      }, path.join(app.getPath('userData'), 'models'), report, signal);
      signal.throwIfAborted();
      const transcriptPath = path.join(outputDirectory, 'transcript.txt');
      await fs.writeFile(transcriptPath, transcript, 'utf8');
      const storedAudioPath = keepAudio ? extraction.audioPath : null;
      if (!keepAudio) await fs.rm(extraction.audioPath);
      eventStore.updateMedia(outputDirectory, videoPath, storedAudioPath);
      eventStore.updateTranscript(outputDirectory, transcript);
      await fs.rm(path.join(outputDirectory, 'transcript.partial.json'), { force: true });

      update({ stage: 'complete', percent: 100, message: 'Transcript ready.' });
      return {
        audioPath: storedAudioPath,
        transcriptPath,
        outputDirectory,
        transcript,
        chunks,
        event: eventStore.get(eventId),
      };
    });
  });

  ipcMain.handle('transcript:save', async (_event, outputDirectory, transcript) => {
    const transcriptionRoot = path.join(app.getPath('userData'), 'transcriptions');
    const saved = await saveTranscript(transcriptionRoot, outputDirectory, transcript);
    eventStore.updateTranscript(outputDirectory, transcript);
    return saved;
  });

  ipcMain.handle('minutes:generate', async (event, outputDirectory, transcript, eventDetails) => {
    if (typeof transcript !== 'string' || !transcript.trim()) {
      throw new Error('There is no transcript to summarize.');
    }
    const currentEvent = eventStore.getByOutputDirectory(outputDirectory);
    if (!currentEvent?.transcript_approved) {
      throw new Error('Approve the reviewed transcript before creating minutes.');
    }

    return startTrackedJob({ eventId: currentEvent.id, kind: 'minutes' }, async ({ signal, update }) => {
      const report = (progress) => {
        update({ ...progress, etaSeconds: undefined });
        event.sender.send('minutes:progress', progress);
      };
      report({ stage: 'minutes-model', message: 'Starting the isolated local minutes AI...' });
      if (eventDetails?.name?.trim() && eventDetails.occurredAt) {
        eventStore.updateDetails(outputDirectory, eventDetails);
      }
      const storedEvent = eventStore.getByOutputDirectory(outputDirectory);
      const setupStatus = await getSetupStatus();
      if (!setupStatus.minutes) {
        report({ stage: 'minutes-model', message: 'Downloading the local minutes model...' });
      }
      const markdown = await generateMinutesInWorker(
        transcript,
        storedEvent,
        outputDirectory,
        path.join(app.getPath('userData'), 'models'),
        report,
        signal,
      );
      if (!setupStatus.minutes) notifyApp('Minutes model ready', 'The local minutes model finished downloading.');
      signal.throwIfAborted();
      const html = markdownToHtml(markdown);
      const transcriptionRoot = path.join(app.getPath('userData'), 'transcriptions');
      const saved = await saveMinutes(transcriptionRoot, outputDirectory, html);
      eventStore.updateMinutes(outputDirectory, saved.html);
      await fs.rm(path.join(outputDirectory, 'minutes.partial.json'), { force: true });
      update({ stage: 'complete', percent: 100, message: 'Minutes draft ready.' });
      return { ...saved, markdown };
    });
  });

  ipcMain.handle('minutes:save', async (_event, outputDirectory, html) => {
    const transcriptionRoot = path.join(app.getPath('userData'), 'transcriptions');
    const saved = await saveMinutes(transcriptionRoot, outputDirectory, html);
    eventStore.updateMinutes(outputDirectory, saved.html);
    return saved;
  });

  ipcMain.handle('minutes:export', async (_event, html, eventName, format = 'docx') => {
    return exportDocument({ html, eventName, format, kind: 'minutes' });
  });

  ipcMain.handle('audio:url', async (_event, eventId) => {
    const event = eventStore.get(eventId);
    if (!event?.audio_path) throw new Error('The extracted audio was not kept for this event.');
    const audioPath = resolveOutputDirectory(
      path.join(app.getPath('userData'), 'transcriptions'),
      path.dirname(event.audio_path),
    );
    const expectedPath = path.join(audioPath, path.basename(event.audio_path));
    await fs.access(expectedPath);
    return pathToFileURL(expectedPath).href;
  });

  ipcMain.handle('transcript:export', async (_event, transcript, eventName, format = 'txt') => {
    const html = transcript.split(/\n{2,}/).map((paragraph) => `<p>${escapeHtml(paragraph).replaceAll('\n', '<br>')}</p>`).join('');
    return exportDocument({ html, eventName, format, kind: 'transcript' });
  });

  ipcMain.handle('export:show-item', async (_event, filePath) => {
    requireLastExport(filePath);
    shell.showItemInFolder(filePath);
  });

  ipcMain.handle('export:open', async (_event, filePath) => {
    requireLastExport(filePath);
    const error = await shell.openPath(filePath);
    if (error) throw new Error(error);
  });

  ipcMain.handle('output:reveal', async (_event, outputDirectory) => {
    const transcriptionRoot = path.join(app.getPath('userData'), 'transcriptions');
    const resolvedDirectory = resolveOutputDirectory(transcriptionRoot, outputDirectory);
    await shell.openPath(resolvedDirectory);
  });

  createWindow(windowState);
  app.on('activate', async () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      const latestWindowState = await loadWindowState(path.join(app.getPath('userData'), 'window-state.json'));
      createWindow(latestWindowState);
    }
  });
});

app.on('before-quit', (event) => {
  confirmQuitDuringJob(event);
  if (forceQuit || !jobManager.current()) {
    for (const worker of activeModelWorkers) worker.kill();
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
