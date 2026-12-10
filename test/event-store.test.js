const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { EventStore } = require('../src/event-store');

async function createTestStore(context, prefix) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  let store;
  context.after(async () => {
    store?.close();
    await fs.rm(directory, { recursive: true, force: true });
  });
  store = new EventStore(path.join(directory, 'events.sqlite'));
  return { directory, store };
}

test('test store closes its database before removing the directory', async (context) => {
  let cleanup;
  const { directory, store } = await createTestStore({ after: (callback) => { cleanup = callback; } }, 'minute-maker-cleanup-');
  const originalRemove = fs.rm;
  context.after(() => originalRemove(directory, { recursive: true, force: true }));
  let removed = false;
  fs.rm = async (...args) => {
    assert.throws(() => store.database.prepare('SELECT 1'));
    removed = true;
    return originalRemove(...args);
  };
  try {
    await cleanup();
  } finally {
    fs.rm = originalRemove;
  }
  assert.equal(removed, true);
});

test('event store persists metadata, transcript, and minutes', async (context) => {
  const { directory, store } = await createTestStore(context, 'minute-maker-events-');
  const outputDirectory = path.join(directory, 'output');

  const event = store.create({
    name: 'Board meeting',
    occurredAt: '2026-12-09T18:00',
    location: 'Town hall',
    organizer: 'County board',
    agenda: '1. Budget\n2. Staffing',
    sourceVideoPath: '/recordings/board.mp4',
    audioPath: null,
    outputDirectory,
    transcript: '[00:00] Meeting opened.',
  });

  assert.equal(store.list()[0].name, 'Board meeting');
  store.updateAgenda(outputDirectory, '1. Revised budget', '/documents/agenda.pdf');
  store.updateTranscript(outputDirectory, '[00:00] Corrected transcript.');
  assert.equal(store.get(event.id).transcript_approved, 0);
  store.approveTranscript(outputDirectory);
  assert.equal(store.get(event.id).transcript_approved, 1);
  store.updateTranscript(outputDirectory, '[00:00] Final corrected transcript.');
  assert.equal(store.get(event.id).transcript_approved, 0);
  store.approveTranscript(outputDirectory);
  store.updateMinutes(outputDirectory, '<h1>Board Minutes</h1>');
  store.updateDetails(outputDirectory, {
    name: 'Corrected board meeting',
    occurredAt: '2026-12-10T18:00',
    location: 'Council chamber',
    organizer: 'Clerk',
    agenda: '1. Revised budget',
  });
  const reopened = store.get(event.id);

  assert.equal(reopened.transcript, '[00:00] Final corrected transcript.');
  assert.equal(reopened.minutes_html, '<h1>Board Minutes</h1>');
  assert.equal(reopened.source_video_path, '/recordings/board.mp4');
  assert.equal(reopened.audio_path, null);
  assert.equal(reopened.name, 'Corrected board meeting');
  assert.equal(reopened.occurred_at, '2026-12-10T18:00');
  assert.equal(reopened.agenda, '1. Revised budget');
  assert.equal(reopened.agenda_path, '/documents/agenda.pdf');
  assert.equal(reopened.transcript_approved, 1);
  assert.equal(reopened.workflow_stage, 'minutes');
});

test('updating details preserves agenda when it is omitted', async (context) => {
  const { directory, store } = await createTestStore(context, 'minute-maker-agenda-');
  const outputDirectory = path.join(directory, 'output');

  const event = store.create({
    name: 'Planning meeting',
    occurredAt: '2026-12-09T18:00',
    outputDirectory,
  });
  store.updateAgenda(outputDirectory, '1. Roads\n2. Water');
  store.updateDetails(outputDirectory, {
    name: 'Planning meeting revised',
    occurredAt: '2026-12-10T18:00',
    location: 'Town hall',
    organizer: 'Clerk',
  });

  assert.equal(store.get(event.id).agenda, '1. Roads\n2. Water');
});

test('event store lists and searches beyond the dashboard history limit', async (context) => {
  const { directory, store } = await createTestStore(context, 'minute-maker-list-');

  for (let index = 1; index <= 21; index += 1) {
    store.create({
      name: `Meeting ${index}`,
      occurredAt: `2026-12-${String(index).padStart(2, '0')}T18:00`,
      location: index === 21 ? 'North Annex' : 'Town hall',
      outputDirectory: path.join(directory, `output-${index}`),
    });
  }

  assert.equal(store.count(), 21);
  assert.equal(store.list().length, 21);
  assert.deepEqual(store.list({ search: 'Meeting 7' }).map((event) => event.name), ['Meeting 7']);
  assert.deepEqual(store.list({ search: 'north annex' }).map((event) => event.name), ['Meeting 21']);
  assert.equal(store.list({ search: 'missing' }).length, 0);
});

test('event store deletes an event and can clone its metadata', async (context) => {
  const { directory, store } = await createTestStore(context, 'minute-maker-event-actions-');
  const event = store.create({
    name: 'Original meeting',
    occurredAt: '2026-12-09T18:00',
    location: 'Town hall',
    organizer: 'Clerk',
    agenda: '1. Budget',
    agendaPath: '/agendas/budget.pdf',
    outputDirectory: path.join(directory, 'original'),
    transcript: 'Old transcript',
    minutesHtml: '<p>Old minutes</p>',
  });

  const copy = store.duplicate(event.id, {
    id: 'copy-id',
    name: `${event.name} copy`,
    outputDirectory: path.join(directory, 'copy'),
  });
  assert.equal(copy.name, 'Original meeting copy');
  assert.equal(copy.agenda, '1. Budget');
  assert.equal(copy.transcript, '');
  assert.equal(copy.minutes_html, '');
  assert.equal(copy.workflow_stage, 'video');

  assert.equal(store.delete(event.id).output_directory, event.output_directory);
  assert.equal(store.get(event.id), null);
});

test('event store rejects missing core metadata', async (context) => {
  const { directory, store } = await createTestStore(context, 'minute-maker-required-');

  assert.throws(() => store.create({
    name: '',
    occurredAt: '2026-12-09T18:00',
    outputDirectory: directory,
  }), /Event name is required/);
});
