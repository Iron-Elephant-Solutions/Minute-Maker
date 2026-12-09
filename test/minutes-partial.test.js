const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const {
  minutesFingerprint,
  readMinutesPartial,
  writeMinutesPartial,
} = require('../src/minutes-partial');

test('minutes partial resumes only matching transcript and event input', async (context) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'minute-maker-partial-'));
  context.after(() => fs.rm(directory, { recursive: true, force: true }));
  const partialPath = path.join(directory, 'minutes.partial.json');
  const event = { name: 'Board meeting', agenda: 'Budget' };
  const fingerprint = minutesFingerprint('Transcript', event);
  const oldFingerprint = createHash('sha256').update(JSON.stringify({ transcript: 'Transcript', event })).digest('hex');
  assert.notEqual(fingerprint, oldFingerprint);
  const completed = [{ index: 0, markdown: '## Discussion\n- Budget' }];

  await writeMinutesPartial(partialPath, { fingerprint, completed });
  assert.deepEqual(await readMinutesPartial(partialPath, fingerprint), { fingerprint, completed });
  assert.deepEqual(
    await readMinutesPartial(partialPath, minutesFingerprint('Changed transcript', event)),
    { fingerprint: minutesFingerprint('Changed transcript', event), completed: [] },
  );
});
