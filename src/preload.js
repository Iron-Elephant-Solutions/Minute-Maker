const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('torMinutes', {
  selectVideo: () => ipcRenderer.invoke('video:select'),
  getPathForFile: (file) => webUtils.getPathForFile(file),
  setupStatus: () => ipcRenderer.invoke('setup:status'),
  downloadModels: () => ipcRenderer.invoke('setup:download'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (settings, options) => ipcRenderer.invoke('settings:save', settings, options),
  testEmail: (settings) => ipcRenderer.invoke('settings:test-email', settings),
  getDiagnostics: () => ipcRenderer.invoke('diagnostics:get'),
  saveDiagnostics: () => ipcRenderer.invoke('diagnostics:save'),
  onDiagnostics: (listener) => {
    const handler = (_event, diagnostics) => listener(diagnostics);
    ipcRenderer.on('diagnostics:update', handler);
    return () => ipcRenderer.removeListener('diagnostics:update', handler);
  },
  completeAutoMode: (eventId, minutesHtml) => ipcRenderer.invoke('auto:complete', eventId, minutesHtml),
  onSetupProgress: (listener) => {
    const handler = (_event, progress) => listener(progress);
    ipcRenderer.on('setup:progress', handler);
    return () => ipcRenderer.removeListener('setup:progress', handler);
  },
  listEvents: (options) => ipcRenderer.invoke('events:list', options),
  countEvents: () => ipcRenderer.invoke('events:count'),
  currentJob: () => ipcRenderer.invoke('job:current'),
  cancelJob: () => ipcRenderer.invoke('job:cancel'),
  onJobUpdate: (listener) => {
    const handler = (_event, job) => listener(job);
    ipcRenderer.on('job:update', handler);
    return () => ipcRenderer.removeListener('job:update', handler);
  },
  onOpenEvent: (listener) => {
    const handler = (_event, eventId) => listener(eventId);
    ipcRenderer.on('event:open', handler);
    return () => ipcRenderer.removeListener('event:open', handler);
  },
  getEvent: (eventId) => ipcRenderer.invoke('events:get', eventId),
  duplicateEvent: (eventId) => ipcRenderer.invoke('events:duplicate', eventId),
  deleteEvent: (eventId) => ipcRenderer.invoke('events:delete', eventId),
  skipAgenda: (eventId) => ipcRenderer.invoke('events:skip-agenda', eventId),
  getAudioUrl: (eventId) => ipcRenderer.invoke('audio:url', eventId),
  createEvent: (eventDetails) => ipcRenderer.invoke('events:create', eventDetails),
  updateEventDetails: (eventId, eventDetails) => ipcRenderer.invoke('events:update-details', eventId, eventDetails),
  selectAgenda: () => ipcRenderer.invoke('agenda:select'),
  extractAgenda: (agendaPath) => ipcRenderer.invoke('agenda:extract', agendaPath),
  saveAgenda: (eventId, agenda, agendaPath) => ipcRenderer.invoke('agenda:save', eventId, agenda, agendaPath),
  onAgendaProgress: (listener) => {
    const handler = (_event, progress) => listener(progress);
    ipcRenderer.on('agenda:progress', handler);
    return () => ipcRenderer.removeListener('agenda:progress', handler);
  },
  approveTranscript: (eventId) => ipcRenderer.invoke('transcript:approve', eventId),
  transcribe: (eventId, videoPath, keepAudio) => ipcRenderer.invoke('video:transcribe', eventId, videoPath, keepAudio),
  onProgress: (listener) => {
    const handler = (_event, progress) => listener(progress);
    ipcRenderer.on('transcription:progress', handler);
    return () => ipcRenderer.removeListener('transcription:progress', handler);
  },
  saveTranscript: (outputDirectory, transcript) => ipcRenderer.invoke('transcript:save', outputDirectory, transcript),
  generateMinutes: (outputDirectory, transcript, eventDetails) => ipcRenderer.invoke('minutes:generate', outputDirectory, transcript, eventDetails),
  saveMinutes: (outputDirectory, html) => ipcRenderer.invoke('minutes:save', outputDirectory, html),
  exportMinutes: (html, eventName, format) => ipcRenderer.invoke('minutes:export', html, eventName, format),
  exportTranscript: (transcript, eventName, format) => ipcRenderer.invoke('transcript:export', transcript, eventName, format),
  showExportedFile: (filePath) => ipcRenderer.invoke('export:show-item', filePath),
  openExportedFile: (filePath) => ipcRenderer.invoke('export:open', filePath),
  onMinutesProgress: (listener) => {
    const handler = (_event, progress) => listener(progress);
    ipcRenderer.on('minutes:progress', handler);
    return () => ipcRenderer.removeListener('minutes:progress', handler);
  },
  revealOutput: (outputDirectory) => ipcRenderer.invoke('output:reveal', outputDirectory),
});
