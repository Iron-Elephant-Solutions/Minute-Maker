const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { resolveOutputDirectory, saveMinutes, saveTranscript } = require('../src/transcript');

test('saveTranscript writes edits inside the transcription root', async (context) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'minute-maker-transcript-'));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  const outputDirectory = path.join(root, 'meeting-1');
  await fs.mkdir(outputDirectory);

  const { transcriptPath } = await saveTranscript(root, outputDirectory, '[00:01] Corrected text');

  assert.equal(await fs.readFile(transcriptPath, 'utf8'), '[00:01] Corrected text');
});

test('saveTranscript rejects directories outside the transcription root', async (context) => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'minute-maker-root-'));
  context.after(() => fs.rm(parent, { recursive: true, force: true }));
  const root = path.join(parent, 'transcriptions');
  const outside = path.join(parent, 'outside');
  await fs.mkdir(root);
  await fs.mkdir(outside);

  await assert.rejects(
    () => saveTranscript(root, outside, 'not allowed'),
    /not valid/,
  );
  await assert.rejects(() => saveTranscript(root, root, 'not allowed'), /not valid/);
});

test('output reveal resolves only directories inside the transcription root', () => {
  const root = path.join(path.parse(process.cwd()).root, 'private', 'transcriptions');
  const valid = path.join(root, 'meeting-1');

  assert.equal(resolveOutputDirectory(root, valid), valid);
  assert.throws(() => resolveOutputDirectory(root, path.join(root, '..', 'outside')), /not valid/);
  assert.throws(() => resolveOutputDirectory(root, root), /not valid/);
});

test('saveMinutes sanitizes rich text without replacing the transcript', async (context) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'minute-maker-rich-text-'));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  const outputDirectory = path.join(root, 'meeting-1');
  await fs.mkdir(outputDirectory);
  await fs.writeFile(path.join(outputDirectory, 'transcript.txt'), 'Original transcript', 'utf8');

  const saved = await saveMinutes(root, outputDirectory, '<h2>Minutes</h2><script>alert(1)</script><p onclick="bad()">Safe text</p>');

  assert.equal(await fs.readFile(path.join(outputDirectory, 'transcript.txt'), 'utf8'), 'Original transcript');
  assert.equal(saved.html, '<h2>Minutes</h2><p>Safe text</p>');
  assert.equal(await fs.readFile(saved.minutesPath, 'utf8'), saved.html);
});
