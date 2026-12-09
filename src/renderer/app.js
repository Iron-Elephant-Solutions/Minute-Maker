const elements = Object.fromEntries([
  'setup-overlay', 'whisper-model-row', 'qwen-model-row', 'setup-progress', 'setup-message',
  'setup-progress-bar', 'setup-error', 'download-models-button', 'job-bar', 'job-label',
  'job-message', 'job-progress-bar', 'job-percent', 'job-time', 'cancel-job-button',
  'dashboard-view', 'wizard-view', 'settings-view', 'settings-button', 'settings-back-button',
  'settings-whisper-row', 'settings-minutes-row', 'settings-whisper-detail', 'settings-minutes-detail',
  'redownload-models-button', 'settings-model-error', 'smtp-recipient', 'smtp-host', 'smtp-port',
  'smtp-security', 'smtp-username', 'smtp-password', 'smtp-format-docx', 'smtp-format-pdf',
  'smtp-format-txt', 'save-settings-button', 'test-email-button', 'settings-feedback', 'replace-smtp-credentials-button',
  'diagnostics-log', 'save-diagnostics-button', 'diagnostics-feedback',
  'event-list', 'event-count', 'event-search', 'dashboard-empty', 'dashboard-empty-title',
  'dashboard-empty-copy', 'new-event-button', 'empty-new-event-button', 'home-button',
  'back-to-events-button', 'wizard-title', 'draft-label', 'wizard-stage', 'event-name',
  'event-datetime', 'event-location', 'event-organizer', 'details-next-button', 'agenda-upload-button',
  'agenda-panel', 'agenda-manual-button',
  'skip-agenda-button', 'agenda-file-name', 'agenda-file-detail', 'agenda-text', 'agenda-progress', 'agenda-progress-message',
  'agenda-progress-bar', 'agenda-next-button', 'video-upload-button', 'video-file-name', 'video-file-detail',
  'recording-panel', 'minutes-panel', 'retry-minutes-button',
  'keep-audio', 'auto-mode', 'transcription-progress', 'transcription-message', 'transcription-progress-bar',
  'transcription-error', 'transcribe-button', 'transcript-editor', 'transcript-meta',
  'reveal-transcript-button', 'approve-transcript-button', 'transcript-find-input',
  'transcript-replace-input', 'find-next-button', 'replace-transcript-button',
  'replace-all-transcript-button', 'minutes-progress', 'minutes-progress-message',
  'minutes-progress-bar', 'rich-toolbar', 'minutes-editor', 'minutes-save-dock', 'discard-minutes-button',
  'save-minutes-button', 'export-minutes-button', 'minutes-export-format', 'minutes-export-result',
  'export-transcript-button', 'transcript-export-format', 'transcript-export-result',
  'regenerate-minutes-button', 'regenerate-confirmation',
  'confirm-regenerate-minutes-button', 'cancel-regenerate-minutes-button', 'workflow-feedback',
  'workflow-feedback-message', 'workflow-feedback-close',
].map((id) => [id, document.getElementById(id)]));

let currentEvent = null;
let selectedVideoPath = null;
let selectedAgendaPath = null;
let savedMinutesHtml = '';
let savedTranscriptText = '';
let transcriptSaveInFlight = null;
let unsubscribeAgendaProgress;
let unsubscribeTranscriptionProgress;
let unsubscribeMinutesProgress;
let unsubscribeSetupProgress;
let activeStep = 1;
let maxReachedStep = 1;
let transcriptAudio;
let dashboardSearchTimer;
let dashboardRequest = 0;
let activeJob = null;
let jobTimer;
let dashboardEvents = [];
let dashboardSearch = '';
let feedbackTimer;

const transcriptAutosave = window.unsavedWork.createDebouncedAction(saveTranscriptDraft, 1500);
const dateFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

window.torMinutes.onJobUpdate(renderJobUpdate);
window.torMinutes.onDiagnostics(renderDiagnostics);
window.torMinutes.onOpenEvent((eventId) => openEvent(eventId));
window.torMinutes.currentJob().then(renderJobUpdate).catch(() => {});
initialize();

async function initialize() {
  const status = await window.torMinutes.setupStatus();
  updateSetupStatus(status);
  if (status.ready) {
    elements['setup-overlay'].classList.add('is-hidden');
    await showDashboard();
  } else {
    elements['setup-overlay'].classList.remove('is-hidden');
  }
}

function updateSetupStatus(status) {
  elements['whisper-model-row'].classList.toggle('is-ready', status.whisper);
  elements['qwen-model-row'].classList.toggle('is-ready', status.minutes);
  if (status.ready) elements['download-models-button'].textContent = 'Whisper ready';
}

function onSetupProgress(progress) {
  elements['setup-message'].textContent = progress.message;
  setProgress(elements['setup-progress-bar'], progress.percent);
}

elements['download-models-button'].addEventListener('click', async () => {
  elements['download-models-button'].disabled = true;
  elements['setup-error'].classList.add('is-hidden');
  elements['setup-progress'].classList.remove('is-hidden');
  unsubscribeSetupProgress?.();
  unsubscribeSetupProgress = window.torMinutes.onSetupProgress(onSetupProgress);
  try {
    const status = await window.torMinutes.downloadModels();
    updateSetupStatus(status);
    if (status.ready) {
      elements['setup-overlay'].classList.add('is-hidden');
      await showDashboard();
    }
  } catch (error) {
    elements['setup-error'].textContent = error.message || 'Model setup failed. Check the connection and try again.';
    elements['setup-error'].classList.remove('is-hidden');
  } finally {
    unsubscribeSetupProgress?.();
    unsubscribeSetupProgress = undefined;
    elements['download-models-button'].disabled = false;
  }
});

[elements['new-event-button'], elements['empty-new-event-button']].forEach((button) => {
  button.addEventListener('click', startNewEvent);
});
elements['home-button'].addEventListener('click', showDashboard);
elements['back-to-events-button'].addEventListener('click', showDashboard);
elements['settings-button'].addEventListener('click', showSettings);
elements['settings-back-button'].addEventListener('click', showDashboard);
elements['redownload-models-button'].addEventListener('click', redownloadModels);
elements['save-settings-button'].addEventListener('click', saveSettings);
elements['replace-smtp-credentials-button'].addEventListener('click', replaceSmtpCredentials);
elements['test-email-button'].addEventListener('click', testEmail);
elements['save-diagnostics-button'].addEventListener('click', saveDiagnostics);
elements['event-search'].addEventListener('input', () => {
  clearTimeout(dashboardSearchTimer);
  dashboardSearchTimer = setTimeout(refreshDashboardEvents, 200);
});
elements['cancel-job-button'].addEventListener('click', async () => {
  elements['cancel-job-button'].disabled = true;
  try {
    await window.torMinutes.cancelJob();
  } catch (error) {
    showFeedback(error.message || 'Could not cancel the job.', true);
  }
});

document.querySelectorAll('[data-back]').forEach((button) => {
  button.addEventListener('click', async () => {
    await showStep(Number(button.dataset.back));
  });
});

elements['details-next-button'].addEventListener('click', saveDetailsAndContinue);
elements['agenda-upload-button'].addEventListener('click', chooseAgenda);
elements['agenda-manual-button'].addEventListener('click', () => {
  setAgendaReviewing(true);
  elements['agenda-text'].focus();
});
wireFileDrop(elements['agenda-upload-button'], (agendaPath) => {
  if (/\.pdf$/i.test(agendaPath)) loadAgenda(agendaPath);
  else elements['agenda-file-detail'].textContent = 'That file is not a PDF.';
});
elements['agenda-next-button'].addEventListener('click', saveAgendaAndContinue);
elements['skip-agenda-button'].addEventListener('click', skipAgenda);
elements['video-upload-button'].addEventListener('click', chooseVideo);
elements['auto-mode'].addEventListener('change', updateRecordingAction);
wireFileDrop(elements['video-upload-button'], setSelectedRecording);
// Without this, a file dropped outside a drop target replaces the app page.
for (const type of ['dragover', 'drop']) {
  document.addEventListener(type, (event) => event.preventDefault());
}
elements['transcribe-button'].addEventListener('click', transcribeVideo);
elements['approve-transcript-button'].addEventListener('click', approveTranscript);
elements['retry-minutes-button'].addEventListener('click', () => generateMinutes());
const regenerationConfirmation = window.wireRegenerationConfirmation({
  panel: elements['regenerate-confirmation'],
  trigger: elements['regenerate-minutes-button'],
  confirm: elements['confirm-regenerate-minutes-button'],
  cancel: elements['cancel-regenerate-minutes-button'],
  onConfirm: generateMinutes,
});
elements['export-minutes-button'].addEventListener('click', exportCurrentMinutes);
elements['export-transcript-button'].addEventListener('click', exportCurrentTranscript);
elements['reveal-transcript-button'].addEventListener('click', revealOutput);
elements['transcript-editor'].addEventListener('input', () => {
  updateTranscriptMeta();
  transcriptAutosave.schedule();
});
elements['transcript-editor'].addEventListener('click', playClickedTranscriptTimestamp);
elements['find-next-button'].addEventListener('click', findNextTranscriptMatch);
elements['replace-transcript-button'].addEventListener('click', replaceTranscriptSelection);
elements['replace-all-transcript-button'].addEventListener('click', replaceAllTranscriptMatches);
elements['minutes-editor'].addEventListener('input', updateMinutesDirtyState);
elements['discard-minutes-button'].addEventListener('click', () => {
  elements['minutes-editor'].innerHTML = savedMinutesHtml;
  updateMinutesDirtyState();
});
elements['save-minutes-button'].addEventListener('click', saveMinutesDocument);
elements['minutes-editor'].addEventListener('paste', pastePlainText);
elements['rich-toolbar'].addEventListener('mousedown', (event) => event.preventDefault());
elements['rich-toolbar'].addEventListener('click', applyFormatting);
elements['workflow-feedback-close'].addEventListener('click', hideFeedback);

document.querySelectorAll('.wizard-step-button').forEach((button) => {
  button.addEventListener('click', () => showStep(Number(button.closest('[data-step]').dataset.step)));
});

document.addEventListener('click', (event) => {
  if (event.target.closest('.event-card-actions')) return;
  document.querySelectorAll('.event-menu').forEach((menu) => { menu.hidden = true; });
  document.querySelectorAll('.event-menu-button').forEach((button) => button.setAttribute('aria-expanded', 'false'));
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    document.querySelectorAll('.event-menu').forEach((menu) => { menu.hidden = true; });
    document.querySelectorAll('.event-menu-button').forEach((button) => button.setAttribute('aria-expanded', 'false'));
  }
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's' && activeStep === 5) {
    event.preventDefault();
    saveMinutesDocument();
  }
});

window.addEventListener('beforeunload', (event) => {
  if (!hasUnsavedMinutes()) return;
  event.preventDefault();
  event.returnValue = '';
});

async function showDashboard() {
  if (!await canLeaveWizard()) return;
  elements['dashboard-view'].classList.remove('is-hidden');
  elements['wizard-view'].classList.add('is-hidden');
  elements['settings-view'].classList.add('is-hidden');
  elements['new-event-button'].disabled = false;
  await refreshDashboardEvents();
}

async function showSettings() {
  if (!await canLeaveWizard()) return;
  elements['dashboard-view'].classList.add('is-hidden');
  elements['wizard-view'].classList.add('is-hidden');
  elements['settings-view'].classList.remove('is-hidden');
  window.torMinutes.getDiagnostics().then(renderDiagnostics).catch((error) => showDiagnosticsFeedback(error.message || 'Could not load diagnostics.', true));
  await loadSettings();
}

function renderDiagnostics(diagnostics) {
  elements['diagnostics-log'].value = diagnostics;
  elements['save-diagnostics-button'].disabled = !diagnostics;
}

function showDiagnosticsFeedback(message, isError = false) {
  elements['diagnostics-feedback'].textContent = message;
  elements['diagnostics-feedback'].classList.toggle('is-error', isError);
  elements['diagnostics-feedback'].classList.remove('is-hidden');
}

async function saveDiagnostics() {
  elements['save-diagnostics-button'].disabled = true;
  elements['diagnostics-feedback'].classList.add('is-hidden');
  try {
    if (await window.torMinutes.saveDiagnostics()) showDiagnosticsFeedback('Diagnostics saved.');
  } catch (error) {
    showDiagnosticsFeedback(error.message || 'Could not save diagnostics.', true);
  } finally {
    elements['save-diagnostics-button'].disabled = !elements['diagnostics-log'].value;
  }
}

async function loadSettings() {
  try {
    const [status, settings] = await Promise.all([
      window.torMinutes.setupStatus(),
      window.torMinutes.getSettings(),
    ]);
    updateSettingsStatus(status);
    populateSettings(settings);
    elements['replace-smtp-credentials-button'].classList.toggle('is-hidden', !settings.credentialIssue);
    if (settings.credentialIssue) showSettingsFeedback(settings.credentialIssue, true);
    else elements['settings-feedback'].classList.add('is-hidden');
  } catch (error) {
    showFeedback(error.message || 'Could not load settings.', true);
  }
}

function updateSettingsStatus(status) {
  elements['settings-whisper-row'].classList.toggle('is-ready', status.whisper);
  elements['settings-minutes-row'].classList.toggle('is-ready', status.minutes);
  elements['settings-whisper-detail'].textContent = status.whisper ? 'Downloaded and ready' : 'Not downloaded';
  elements['settings-minutes-detail'].textContent = status.minutes ? 'Downloaded and ready' : 'Not downloaded';
}

function populateSettings(settings) {
  elements['smtp-recipient'].value = settings.recipient || '';
  elements['smtp-host'].value = settings.host || '';
  elements['smtp-port'].value = settings.port || 587;
  elements['smtp-security'].value = settings.security || 'tls';
  elements['smtp-username'].value = settings.username || '';
  elements['smtp-password'].value = settings.password || '';
  elements['smtp-format-docx'].checked = settings.formats?.includes('docx') ?? true;
  elements['smtp-format-pdf'].checked = settings.formats?.includes('pdf') ?? false;
  elements['smtp-format-txt'].checked = settings.formats?.includes('txt') ?? true;
}

function collectSettings() {
  const formats = [];
  if (elements['smtp-format-docx'].checked) formats.push('docx');
  if (elements['smtp-format-pdf'].checked) formats.push('pdf');
  if (elements['smtp-format-txt'].checked) formats.push('txt');
  return {
    recipient: elements['smtp-recipient'].value.trim(),
    host: elements['smtp-host'].value.trim(),
    port: Number(elements['smtp-port'].value) || 587,
    security: elements['smtp-security'].value,
    username: elements['smtp-username'].value,
    password: elements['smtp-password'].value,
    formats,
  };
}

async function saveSettings() {
  await persistSettings(false);
}

async function replaceSmtpCredentials() {
  if (!window.confirm('Replace the saved SMTP credentials with the settings entered here?')) return;
  await persistSettings(true);
}

async function persistSettings(replaceCredentials) {
  setButtonBusy(elements['save-settings-button'], true, 'Saving...');
  try {
    const result = await window.torMinutes.saveSettings(collectSettings(), { replaceCredentials });
    elements['replace-smtp-credentials-button'].classList.toggle('is-hidden', !result.credentialIssue);
    showSettingsFeedback(result.credentialIssue || 'Settings saved.', Boolean(result.credentialIssue));
  } catch (error) {
    showSettingsFeedback(error.message || 'Could not save settings.', true);
  } finally {
    setButtonBusy(elements['save-settings-button'], false, 'Save settings');
  }
}

async function testEmail() {
  setButtonBusy(elements['test-email-button'], true, 'Sending...');
  try {
    await window.torMinutes.testEmail(collectSettings());
    showSettingsFeedback('Test email sent.');
  } catch (error) {
    showSettingsFeedback(error.message || 'Could not send test email.', true);
  } finally {
    setButtonBusy(elements['test-email-button'], false, 'Send test email');
  }
}

async function redownloadModels() {
  elements['redownload-models-button'].disabled = true;
  elements['settings-model-error'].classList.add('is-hidden');
  try {
    const status = await window.torMinutes.downloadModels();
    updateSettingsStatus(status);
  } catch (error) {
    elements['settings-model-error'].textContent = error.message || 'Model download failed.';
    elements['settings-model-error'].classList.remove('is-hidden');
  } finally {
    elements['redownload-models-button'].disabled = false;
  }
}

function showSettingsFeedback(message, isError = false) {
  elements['settings-feedback'].textContent = message;
  elements['settings-feedback'].classList.toggle('is-error', isError);
  elements['settings-feedback'].classList.remove('is-hidden');
}

async function refreshDashboardEvents() {
  const request = ++dashboardRequest;
  const search = elements['event-search'].value.trim();
  const [events, total] = await Promise.all([
    window.torMinutes.listEvents({ search }),
    window.torMinutes.countEvents(),
  ]);
  if (request !== dashboardRequest) return;
  elements['event-count'].textContent = total;
  dashboardEvents = events;
  dashboardSearch = search;
  renderEvents(events, search);
}

function renderEvents(events, search) {
  elements['event-list'].replaceChildren();
  elements['dashboard-empty'].classList.toggle('is-hidden', events.length > 0);
  const hasSearch = Boolean(search);
  elements['dashboard-empty-title'].textContent = hasSearch ? 'No matching events' : 'No events yet';
  elements['dashboard-empty-copy'].textContent = hasSearch
    ? 'Try a different event name or location.'
    : 'Create an event to collect its agenda, transcript, and approved minutes.';
  elements['empty-new-event-button'].classList.toggle('is-hidden', hasSearch);
  for (const event of events) {
    const card = document.createElement('article');
    card.className = 'event-card';
    card.dataset.eventId = event.id;

    const top = document.createElement('span');
    top.className = 'event-card-top';
    const date = document.createElement('span');
    date.className = 'event-date';
    date.textContent = formatEventDate(event.occurred_at);
    const stage = document.createElement('span');
    stage.className = 'event-stage';
    stage.textContent = stageLabel(event);
    top.append(date, stage);

    const title = document.createElement('h2');
    title.textContent = event.name;
    const location = document.createElement('p');
    location.className = 'event-location';
    location.textContent = event.location || 'Location not specified';
    const footer = document.createElement('span');
    footer.className = 'event-card-footer';
    if (event.has_agenda) footer.append(makeChip('Agenda'));
    if (event.has_transcript) footer.append(makeChip('Transcript'));
    if (event.has_minutes) footer.append(makeChip('Minutes'));

    const actions = document.createElement('div');
    actions.className = 'event-card-actions';
    const menuButton = document.createElement('button');
    menuButton.type = 'button';
    menuButton.className = 'event-menu-button';
    menuButton.textContent = '\u22ee';
    menuButton.setAttribute('aria-label', `Actions for ${event.name}`);
    menuButton.setAttribute('aria-haspopup', 'menu');
    menuButton.setAttribute('aria-expanded', 'false');
    const menu = document.createElement('div');
    menu.className = 'event-menu';
    menu.hidden = true;
    menu.setAttribute('role', 'menu');
    const duplicate = document.createElement('button');
    duplicate.type = 'button';
    duplicate.textContent = 'Duplicate';
    duplicate.setAttribute('role', 'menuitem');
    duplicate.addEventListener('click', () => {
      menu.hidden = true;
      menuButton.setAttribute('aria-expanded', 'false');
      duplicateEvent(event);
    });
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'danger-action';
    remove.textContent = 'Delete';
    remove.setAttribute('role', 'menuitem');
    remove.addEventListener('click', () => {
      menu.hidden = true;
      menuButton.setAttribute('aria-expanded', 'false');
      deleteEvent(event);
    });
    menu.append(duplicate, remove);
    menuButton.addEventListener('click', (clickEvent) => {
      clickEvent.stopPropagation();
      const opening = menu.hidden;
      document.querySelectorAll('.event-menu').forEach((otherMenu) => { otherMenu.hidden = true; });
      document.querySelectorAll('.event-menu-button').forEach((button) => button.setAttribute('aria-expanded', 'false'));
      menu.hidden = !opening;
      menuButton.setAttribute('aria-expanded', String(opening));
    });
    menu.addEventListener('click', (clickEvent) => clickEvent.stopPropagation());
    actions.append(menuButton, menu);

    top.append(actions);

    const bottomAction = document.createElement('div');
    bottomAction.className = 'event-card-bottom-action';
    const openButton = document.createElement('button');
    openButton.type = 'button';
    openButton.className = 'event-continue';
    openButton.textContent = event.has_minutes ? 'Open' : 'Continue';
    openButton.addEventListener('click', () => openEvent(event.id));
    bottomAction.append(openButton);
    card.append(top, title, location, footer, bottomAction);
    elements['event-list'].append(card);
  }
}

async function duplicateEvent(event) {
  try {
    const copy = await window.torMinutes.duplicateEvent(event.id);
    await refreshDashboardEvents();
    showFeedback(`Created ${copy.name}.`);
  } catch (error) {
    showFeedback(error.message || 'Could not duplicate the event.', true);
  }
}

async function deleteEvent(event) {
  if (!window.confirm(`Delete “${event.name}” and its saved files?`)) return;
  try {
    await window.torMinutes.deleteEvent(event.id);
    await refreshDashboardEvents();
    showFeedback(`${event.name} deleted.`);
  } catch (error) {
    showFeedback(error.message || 'Could not delete the event.', true);
  }
}

function makeChip(text) {
  const chip = document.createElement('span');
  chip.className = 'event-chip';
  chip.textContent = text;
  return chip;
}

function stageLabel(event) {
  if (activeJob?.eventId === event.id) {
    return activeJob.kind === 'minutes' ? 'Drafting minutes' : 'Transcribing';
  }
  if (event.has_minutes) return 'Complete';
  if (event.transcript_approved) return 'Minutes draft';
  if (event.has_transcript) return 'Review transcript';
  if (event.workflow_stage === 'video') return 'Needs recording';
  if (event.workflow_stage === 'agenda') return 'Needs agenda';
  return 'Draft';
}

async function openEvent(eventId) {
  if (!await canLeaveWizard()) return;
  let event;
  try {
    event = await window.torMinutes.getEvent(eventId);
  } catch (error) {
    showFeedback(error.message || 'Could not open the event.', true);
    return;
  }
  if (!event) {
    showFeedback('That event is no longer available.', true);
    return;
  }
  currentEvent = event;
  selectedVideoPath = event.source_video_path || null;
  selectedAgendaPath = event.agenda_path || null;
  savedMinutesHtml = event.minutes_html || '';
  populateEvent(event);
  showWizard();
  const step = event.minutes_html
    ? 5
    : event.transcript_approved
      ? 5
      : event.transcript
        ? 4
        : event.source_video_path
          ? 4
          : event.workflow_stage === 'video'
            ? 3
            : 2;
  maxReachedStep = step;
  await showStep(step);
  if (step === 5 && !savedMinutesHtml) await generateMinutes();
}

async function startNewEvent() {
  if (!await canLeaveWizard()) return;
  currentEvent = null;
  selectedVideoPath = null;
  selectedAgendaPath = null;
  savedMinutesHtml = '';
  maxReachedStep = 1;
  activeStep = 1;
  populateEvent(null);
  showWizard();
  await showStep(1);
  elements['event-name'].focus();
}

function populateEvent(event) {
  transcriptAutosave.cancel();
  regenerationConfirmation.close();
  savedTranscriptText = event?.transcript || '';
  elements['event-name'].value = event?.name || '';
  elements['event-datetime'].value = event?.occurred_at || toLocalDateTimeValue(new Date());
  elements['event-location'].value = event?.location || '';
  elements['event-organizer'].value = event?.organizer || '';
  elements['agenda-text'].value = event?.agenda || '';
  elements['transcript-editor'].value = event?.transcript || '';
  elements['minutes-editor'].innerHTML = event?.minutes_html || '';
  elements['recording-panel'].classList.toggle('is-selected', Boolean(event?.source_video_path));
  elements['minutes-panel'].classList.toggle('is-reviewing', Boolean(event?.minutes_html));
  elements['export-minutes-button'].disabled = !event?.minutes_html;
  elements['minutes-export-result'].classList.add('is-hidden');
  elements['transcript-export-result'].classList.add('is-hidden');
  elements['agenda-file-name'].textContent = basename(event?.agenda_path) || 'Choose or drop the agenda PDF';
  elements['agenda-file-detail'].textContent = event?.agenda_path ? 'Saved agenda reference' : 'Text or scanned PDF · read locally on this computer';
  setAgendaReviewing(Boolean(event?.agenda));
  elements['video-file-name'].textContent = basename(event?.source_video_path) || 'Choose or drop a recording';
  elements['video-file-detail'].textContent = event?.source_video_path ? 'Saved source reference; recording was not copied' : 'Audio: MP3, WAV, M4A, AAC, FLAC, OGG, Opus, WMA. Video: MP4, MOV, MKV, AVI, WebM, M4V, WMV.';
  elements['keep-audio'].checked = Boolean(event?.audio_path);
  elements['transcribe-button'].disabled = !event?.source_video_path;
  updateTranscriptMeta();
  updateMinutesDirtyState();
}

function showWizard() {
  elements['dashboard-view'].classList.add('is-hidden');
  elements['wizard-view'].classList.remove('is-hidden');
  elements['new-event-button'].disabled = false;
  elements['wizard-title'].textContent = currentEvent?.name || 'New event';
  elements['draft-label'].textContent = currentEvent?.minutes_html ? 'Saved' : 'Draft';
}

async function showStep(step) {
  const requestedStep = Math.max(1, Math.min(5, step));
  if (requestedStep > maxReachedStep) return false;
  const nextStep = requestedStep;
  if (nextStep !== activeStep && activeStep === 4) {
    const saved = await transcriptAutosave.flush();
    if (saved === false) return false;
  }
  activeStep = nextStep;
  document.querySelectorAll('.wizard-panel').forEach((panel) => {
    const isActive = Number(panel.dataset.panel) === activeStep;
    panel.hidden = !isActive;
  });
  document.querySelectorAll('.wizard-steps li').forEach((item) => {
    const itemStep = Number(item.dataset.step);
    const button = item.querySelector('.wizard-step-button');
    const isActive = itemStep === activeStep;
    item.classList.toggle('is-active', isActive);
    item.classList.toggle('is-complete', itemStep < activeStep);
    button.disabled = itemStep > maxReachedStep;
    if (isActive) button.setAttribute('aria-current', 'step');
    else button.removeAttribute('aria-current');
  });
  elements['wizard-stage']?.scrollTo?.({ top: 0, behavior: 'smooth' });
  return true;
}

async function saveDetailsAndContinue() {
  const details = getEventDetails();
  if (!details.name || !details.occurredAt) {
    showFeedback('Event name and date/time are required.', true);
    return;
  }
  setButtonBusy(elements['details-next-button'], true, 'Saving...');
  try {
    currentEvent = currentEvent
      ? await window.torMinutes.updateEventDetails(currentEvent.id, details)
      : await window.torMinutes.createEvent(details);
    elements['wizard-title'].textContent = currentEvent.name;
    maxReachedStep = Math.max(maxReachedStep, 2);
    await showStep(2);
  } catch (error) {
    showFeedback(error.message, true);
  } finally {
    setButtonBusy(elements['details-next-button'], false, 'Continue to agenda');
  }
}

async function chooseAgenda() {
  const agendaPath = await window.torMinutes.selectAgenda();
  if (agendaPath) await loadAgenda(agendaPath);
}

function setAgendaReviewing(reviewing) {
  elements['agenda-panel'].classList.toggle('is-reviewing', reviewing);
}

function wireFileDrop(target, onPath) {
  target.addEventListener('dragover', (event) => {
    event.preventDefault();
    target.classList.add('is-dragging');
  });
  target.addEventListener('dragleave', () => target.classList.remove('is-dragging'));
  target.addEventListener('drop', (event) => {
    event.preventDefault();
    target.classList.remove('is-dragging');
    const file = event.dataTransfer?.files[0];
    if (file) onPath(window.torMinutes.getPathForFile(file));
  });
}

async function loadAgenda(agendaPath) {
  selectedAgendaPath = agendaPath;
  elements['agenda-file-name'].textContent = basename(agendaPath);
  elements['agenda-file-detail'].textContent = 'Extracting agenda text locally...';
  elements['agenda-progress'].classList.remove('is-hidden');
  unsubscribeAgendaProgress?.();
  unsubscribeAgendaProgress = window.torMinutes.onAgendaProgress((progress) => {
    elements['agenda-progress-message'].textContent = progress.message;
    setProgress(elements['agenda-progress-bar'], progress.percent);
  });
  try {
    const extracted = await window.torMinutes.extractAgenda(agendaPath);
    elements['agenda-text'].value = extracted.text;
    setAgendaReviewing(true);
    elements['agenda-file-detail'].textContent = `${extracted.pageCount} page${extracted.pageCount === 1 ? '' : 's'} · ${extracted.usedOcr ? 'OCR used' : 'native text'}`;
  } catch (error) {
    elements['agenda-file-detail'].textContent = error.message || 'Could not read this PDF.';
  } finally {
    unsubscribeAgendaProgress?.();
    unsubscribeAgendaProgress = undefined;
    elements['agenda-progress'].classList.add('is-hidden');
  }
}

async function skipAgenda() {
  if (!currentEvent) return;
  try {
    currentEvent = await window.torMinutes.skipAgenda(currentEvent.id);
    maxReachedStep = Math.max(maxReachedStep, 3);
    await showStep(3);
  } catch (error) {
    showFeedback(error.message || 'Could not skip the agenda.', true);
  }
}

async function saveAgendaAndContinue() {
  if (!currentEvent) return;
  const agenda = elements['agenda-text'].value.trim();
  if (!agenda) {
    showFeedback('Add or extract agenda text before continuing.', true);
    return;
  }
  setButtonBusy(elements['agenda-next-button'], true, 'Saving...');
  try {
    currentEvent = await window.torMinutes.saveAgenda(currentEvent.id, agenda, selectedAgendaPath);
    maxReachedStep = Math.max(maxReachedStep, 3);
    await showStep(3);
  } catch (error) {
    showFeedback(error.message, true);
  } finally {
    setButtonBusy(elements['agenda-next-button'], false, 'Save agenda & continue');
  }
}

async function chooseVideo() {
  setSelectedRecording(await window.torMinutes.selectVideo());
}

function setSelectedRecording(recordingPath) {
  if (!recordingPath) return;
  selectedVideoPath = recordingPath;
  elements['recording-panel'].classList.add('is-selected');
  elements['video-file-name'].textContent = basename(recordingPath);
  elements['video-file-detail'].textContent = 'Ready for local transcription';
  elements['transcribe-button'].disabled = false;
  updateRecordingAction();
}

function updateRecordingAction() {
  elements['transcribe-button'].textContent = elements['auto-mode'].checked
    ? 'Start Auto Mode'
    : 'Create transcript';
}

async function transcribeVideo() {
  if (!currentEvent || !selectedVideoPath) return;
  elements['recording-panel'].classList.add('is-processing');
  setButtonBusy(elements['transcribe-button'], true, 'Transcribing...');
  elements['transcription-error'].classList.add('is-hidden');
  elements['transcription-progress'].classList.remove('is-hidden');
  unsubscribeTranscriptionProgress?.();
  unsubscribeTranscriptionProgress = window.torMinutes.onProgress((progress) => {
    elements['transcription-message'].textContent = progress.message;
    setProgress(elements['transcription-progress-bar'], progress.percent);
  });
  const eventId = currentEvent.id;
  try {
    const result = await window.torMinutes.transcribe(eventId, selectedVideoPath, elements['keep-audio'].checked);
    if (currentEvent?.id !== eventId || elements['wizard-view'].classList.contains('is-hidden')) {
      await refreshDashboardEvents();
      return;
    }
    currentEvent = result.event;
    savedTranscriptText = result.transcript;
    elements['transcript-editor'].value = result.transcript;
    updateTranscriptMeta();
    maxReachedStep = Math.max(maxReachedStep, 4);
    if (elements['auto-mode'].checked) {
      currentEvent = await window.torMinutes.approveTranscript(currentEvent.id);
      maxReachedStep = Math.max(maxReachedStep, 5);
      await showStep(5);
      const minutesCreated = await generateMinutes(true);
      if (minutesCreated) await runAutoModeCompletion();
      return;
    }
    await showStep(4);
    showFeedback('Transcript ready for review.');
  } catch (error) {
    if (error.name === 'AbortError') showFeedback('Transcription cancelled.');
    else {
      elements['transcription-error'].textContent = error.message || 'Transcription failed.';
      elements['transcription-error'].classList.remove('is-hidden');
    }
  } finally {
    unsubscribeTranscriptionProgress?.();
    unsubscribeTranscriptionProgress = undefined;
    elements['transcription-progress'].classList.add('is-hidden');
    elements['recording-panel'].classList.remove('is-processing');
    setButtonBusy(elements['transcribe-button'], false, elements['auto-mode'].checked ? 'Start Auto Mode' : 'Create transcript');
  }
}

async function approveTranscript() {
  if (!currentEvent) return;
  setButtonBusy(elements['approve-transcript-button'], true, 'Approving...');
  try {
    const saved = await transcriptAutosave.flush();
    if (saved === false) return;
    currentEvent = await window.torMinutes.approveTranscript(currentEvent.id);
    maxReachedStep = Math.max(maxReachedStep, 5);
    await showStep(5);
    await generateMinutes();
  } catch (error) {
    showFeedback(error.message || 'Could not approve the transcript.', true);
  } finally {
    setButtonBusy(elements['approve-transcript-button'], false, 'Approve & create minutes');
  }
}

async function generateMinutes(autoMode = false) {
  if (!currentEvent?.transcript_approved) {
    showFeedback('Approve the transcript before creating minutes.', true);
    return;
  }
  const eventId = currentEvent.id;
  elements['minutes-progress'].classList.remove('is-hidden');
  elements['minutes-panel'].classList.add('is-processing');
  elements['regenerate-minutes-button'].disabled = true;
  unsubscribeMinutesProgress?.();
  unsubscribeMinutesProgress = window.torMinutes.onMinutesProgress((progress) => {
    elements['minutes-progress-message'].textContent = progress.message;
    setProgress(elements['minutes-progress-bar'], progress.percent);
  });
  try {
    const minutes = await window.torMinutes.generateMinutes(
      currentEvent.output_directory,
      elements['transcript-editor'].value,
      getEventDetails(),
    );
    if (currentEvent?.id !== eventId || elements['wizard-view'].classList.contains('is-hidden')) {
      await refreshDashboardEvents();
      return false;
    }
    savedMinutesHtml = minutes.html;
    elements['minutes-editor'].innerHTML = savedMinutesHtml;
    elements['minutes-panel'].classList.add('is-reviewing');
    elements['draft-label'].textContent = 'Saved';
    elements['export-minutes-button'].disabled = false;
    updateMinutesDirtyState();
    showFeedback(autoMode ? 'Minutes draft created. Processing Auto Mode exports.' : 'Minutes draft created. Review it before publishing.');
    return true;
  } catch (error) {
    if (error.name === 'AbortError') showFeedback('Minutes generation cancelled.');
    else showFeedback(error.message || 'Could not create minutes.', true);
    return false;
  } finally {
    unsubscribeMinutesProgress?.();
    unsubscribeMinutesProgress = undefined;
    elements['minutes-progress'].classList.add('is-hidden');
    elements['minutes-panel'].classList.remove('is-processing');
    elements['regenerate-minutes-button'].disabled = false;
  }
}

async function runAutoModeCompletion() {
  if (!currentEvent) return;
  try {
    const html = elements['minutes-editor'].innerHTML;
    const result = await window.torMinutes.completeAutoMode(currentEvent.id, html);
    if (result.emailError) showFeedback(`Auto Mode exports completed. ${result.emailError}`, true);
    else showFeedback(result.emailed ? 'Auto Mode exports completed and email sent.' : 'Auto Mode exports completed. No email was sent.');
  } catch (error) {
    showFeedback(error.message || 'Auto Mode finished, but export or email delivery failed.', true);
  }
}

async function exportCurrentMinutes() {
  const html = elements['minutes-editor'].innerHTML;
  if (!currentEvent || !html.trim()) return;
  elements['export-minutes-button'].disabled = true;
  try {
    if (await saveMinutesDocument() === false) return;
    const exported = await window.torMinutes.exportMinutes(
      elements['minutes-editor'].innerHTML,
      elements['event-name'].value.trim() || currentEvent.name,
      elements['minutes-export-format'].value,
    );
    if (exported) renderExportResult(elements['minutes-export-result'], exported);
  } catch (error) {
    showFeedback(error.message || 'Could not export minutes.', true);
  } finally {
    elements['export-minutes-button'].disabled = false;
  }
}

async function exportCurrentTranscript() {
  if (!currentEvent || !elements['transcript-editor'].value.trim()) return;
  elements['export-transcript-button'].disabled = true;
  try {
    if (await transcriptAutosave.flush() === false) return;
    const exported = await window.torMinutes.exportTranscript(
      elements['transcript-editor'].value,
      elements['event-name'].value.trim() || currentEvent.name,
      elements['transcript-export-format'].value,
    );
    if (exported) renderExportResult(elements['transcript-export-result'], exported);
  } catch (error) {
    showFeedback(error.message || 'Could not export the transcript.', true);
  } finally {
    elements['export-transcript-button'].disabled = false;
  }
}

function renderExportResult(container, exported) {
  const name = basename(exported.filePath);
  container.replaceChildren();
  const label = document.createElement('span');
  label.textContent = `Exported ${name}`;
  const show = document.createElement('button');
  show.type = 'button';
  show.className = 'text-button';
  show.textContent = 'Show in folder';
  show.addEventListener('click', () => window.torMinutes.showExportedFile(exported.filePath));
  const open = document.createElement('button');
  open.type = 'button';
  open.className = 'text-button';
  open.textContent = 'Open';
  open.addEventListener('click', () => window.torMinutes.openExportedFile(exported.filePath));
  container.append(label, show, open);
  container.classList.remove('is-hidden');
}

async function saveMinutesDocument() {
  if (!currentEvent || elements['minutes-editor'].innerHTML === savedMinutesHtml) return true;
  elements['save-minutes-button'].disabled = true;
  try {
    const saved = await window.torMinutes.saveMinutes(currentEvent.output_directory, elements['minutes-editor'].innerHTML);
    savedMinutesHtml = saved.html;
    elements['minutes-editor'].innerHTML = savedMinutesHtml;
    updateMinutesDirtyState();
    showFeedback('Minutes saved.');
    return true;
  } catch (error) {
    showFeedback(error.message || 'Could not save minutes.', true);
    return false;
  } finally {
    elements['save-minutes-button'].disabled = false;
  }
}

function updateMinutesDirtyState() {
  elements['minutes-save-dock'].classList.toggle('is-hidden', !hasUnsavedMinutes());
}

function hasUnsavedMinutes() {
  return Boolean(currentEvent) && elements['minutes-editor'].innerHTML !== savedMinutesHtml;
}

async function canLeaveWizard() {
  if (elements['wizard-view'].classList.contains('is-hidden')) return true;
  const confirmed = window.unsavedWork.canLeaveDirtyMinutes(
    hasUnsavedMinutes(),
    (message) => window.confirm(message),
  );
  if (!confirmed) return false;
  return await transcriptAutosave.flush() !== false;
}

async function saveTranscriptDraft() {
  if (transcriptSaveInFlight) await transcriptSaveInFlight;
  if (!currentEvent?.output_directory) return true;
  const transcript = elements['transcript-editor'].value;
  if (transcript === savedTranscriptText) return true;
  const eventId = currentEvent.id;
  const outputDirectory = currentEvent.output_directory;
  transcriptSaveInFlight = window.torMinutes.saveTranscript(outputDirectory, transcript)
    .then(() => {
      savedTranscriptText = transcript;
      if (currentEvent?.id === eventId) {
        currentEvent.transcript = transcript;
        currentEvent.transcript_approved = 0;
      }
      return true;
    })
    .catch((error) => {
      showFeedback(error.message || 'Could not save transcript changes.', true);
      return false;
    })
    .finally(() => {
      transcriptSaveInFlight = null;
    });
  return transcriptSaveInFlight;
}

function applyFormatting(event) {
  const button = event.target.closest('[data-command]');
  if (!button) return;
  document.execCommand(button.dataset.command, false, button.dataset.value ?? null);
  elements['minutes-editor'].focus();
  updateMinutesDirtyState();
}

function pastePlainText(event) {
  event.preventDefault();
  document.execCommand('insertText', false, event.clipboardData?.getData('text/plain') ?? '');
}

function revealOutput() {
  if (currentEvent?.output_directory) window.torMinutes.revealOutput(currentEvent.output_directory);
}

function findNextTranscriptMatch() {
  const query = elements['transcript-find-input'].value;
  if (!query) return;
  const text = elements['transcript-editor'].value;
  const lowerText = text.toLocaleLowerCase();
  const lowerQuery = query.toLocaleLowerCase();
  const from = elements['transcript-editor'].selectionEnd;
  let index = lowerText.indexOf(lowerQuery, from);
  if (index < 0) index = lowerText.indexOf(lowerQuery);
  if (index < 0) {
    showFeedback(`No matches for “${query}”.`);
    return;
  }
  elements['transcript-editor'].focus();
  elements['transcript-editor'].setSelectionRange(index, index + query.length);
}

function replaceTranscriptSelection() {
  const query = elements['transcript-find-input'].value;
  if (!query) return;
  const editor = elements['transcript-editor'];
  if (editor.value.slice(editor.selectionStart, editor.selectionEnd).toLocaleLowerCase() !== query.toLocaleLowerCase()) {
    findNextTranscriptMatch();
    return;
  }
  replaceSelection(elements['transcript-replace-input'].value);
}

function replaceAllTranscriptMatches() {
  const query = elements['transcript-find-input'].value;
  if (!query) return;
  const regex = new RegExp(escapeRegExp(query), 'gi');
  const replacement = elements['transcript-replace-input'].value;
  const matches = elements['transcript-editor'].value.match(regex)?.length ?? 0;
  elements['transcript-editor'].value = elements['transcript-editor'].value.replace(regex, replacement);
  updateTranscriptMeta();
  transcriptAutosave.schedule();
  showFeedback(matches ? `Replaced ${matches} match${matches === 1 ? '' : 'es'}.` : `No matches for “${query}”.`);
}

function replaceSelection(replacement) {
  const editor = elements['transcript-editor'];
  const start = editor.selectionStart;
  const end = editor.selectionEnd;
  editor.setRangeText(replacement, start, end, 'end');
  updateTranscriptMeta();
  transcriptAutosave.schedule();
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function playClickedTranscriptTimestamp() {
  if (!currentEvent) return;
  const editor = elements['transcript-editor'];
  const position = editor.selectionStart;
  const lineStart = editor.value.lastIndexOf('\n', position - 1) + 1;
  const lineEnd = editor.value.indexOf('\n', position);
  const line = editor.value.slice(lineStart, lineEnd < 0 ? editor.value.length : lineEnd);
  const timestamp = line.match(/^\[(?:(\d+):)?(\d{1,2}):(\d{2})\]/);
  if (!timestamp) return;
  const seconds = Number(timestamp[1] || 0) * 3600 + Number(timestamp[2]) * 60 + Number(timestamp[3]);
  await playAudioAt(seconds);
}

async function playAudioAt(seconds) {
  try {
    const url = await window.torMinutes.getAudioUrl(currentEvent.id);
    transcriptAudio?.pause();
    transcriptAudio = new Audio(url);
    transcriptAudio.addEventListener('loadedmetadata', () => {
      transcriptAudio.currentTime = Math.min(seconds, Math.max(0, transcriptAudio.duration - 0.1));
      transcriptAudio.play();
    }, { once: true });
    showFeedback(`Playing retained audio from ${formatDuration(seconds)}.`);
  } catch (error) {
    showFeedback(error.message || 'Could not play the retained audio.', true);
  }
}

function updateTranscriptMeta() {
  const text = elements['transcript-editor'].value.trim();
  const words = text ? text.split(/\s+/).length : 0;
  elements['transcript-meta'].textContent = `${words.toLocaleString()} words · editable`;
}

function renderJobUpdate(job) {
  activeJob = job;
  elements['job-bar'].classList.toggle('is-hidden', !job);
  clearInterval(jobTimer);
  elements['cancel-job-button'].disabled = false;
  if (!job) {
    updateDashboardJobStatuses();
    return;
  }

  elements['job-label'].textContent = job.kind === 'minutes' ? 'Drafting minutes' : 'Creating transcript';
  elements['job-message'].textContent = job.message || 'Working locally...';
  setProgress(elements['job-progress-bar'], job.percent);
  refreshJobTiming();
  jobTimer = setInterval(refreshJobTiming, 1000);
  updateDashboardJobStatuses();
}

function refreshJobTiming() {
  if (!activeJob) return;
  const elapsedSeconds = Math.max(0, Math.floor((Date.now() - new Date(activeJob.startedAt).getTime()) / 1000));
  elements['job-time'].textContent = `Elapsed ${formatDuration(elapsedSeconds)} · ETA ${Number.isFinite(activeJob.etaSeconds) ? formatDuration(activeJob.etaSeconds) : '--'}`;
  elements['job-percent'].textContent = Number.isFinite(activeJob.percent) ? `${Math.round(activeJob.percent)}%` : 'Working';
}

function updateDashboardJobStatuses() {
  if (elements['dashboard-view'].classList.contains('is-hidden')) return;
  const eventsById = new Map(dashboardEvents.map((event) => [event.id, event]));
  for (const card of elements['event-list'].querySelectorAll('[data-event-id]')) {
    const event = eventsById.get(card.dataset.eventId);
    if (event) card.querySelector('.event-stage').textContent = stageLabel(event);
  }
}

function setProgress(progress, percent) {
  if (Number.isFinite(percent)) {
    progress.value = Math.max(0, Math.min(100, percent));
  } else {
    progress.removeAttribute('value');
  }
}

function formatDuration(totalSeconds) {
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor(totalSeconds % 3600 / 60);
  const seconds = Math.floor(totalSeconds % 60);
  if (hours) return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

function getEventDetails() {
  return {
    name: elements['event-name'].value.trim(),
    occurredAt: elements['event-datetime'].value,
    location: elements['event-location'].value.trim(),
    organizer: elements['event-organizer'].value.trim(),
  };
}

function setButtonBusy(button, busy, label) {
  button.disabled = busy;
  button.textContent = label;
}

function showFeedback(message, isError = false) {
  elements['workflow-feedback-message'].textContent = message;
  elements['workflow-feedback'].classList.toggle('is-error', isError);
  elements['workflow-feedback'].setAttribute('role', isError ? 'alert' : 'status');
  elements['workflow-feedback'].classList.remove('is-hidden');
  clearTimeout(feedbackTimer);
  feedbackTimer = setTimeout(hideFeedback, isError ? 8000 : 4000);
}

function hideFeedback() {
  clearTimeout(feedbackTimer);
  elements['workflow-feedback'].classList.add('is-hidden');
}

function basename(filePath) {
  return filePath ? filePath.split(/[/\\]/).pop() : '';
}

function formatEventDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : dateFormatter.format(date);
}

function toLocalDateTimeValue(date) {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 16);
}
