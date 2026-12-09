const test = require('node:test');
const assert = require('node:assert/strict');
const {
  buildAudioBlocks,
  formatTranscriptTimestamp,
  parseSilenceLog,
  resumeCompletedBlocks,
} = require('../src/transcription-plan');

test('silence parser pairs starts and ends from ffmpeg output', () => {
  const silences = parseSilenceLog([
    '[silencedetect] silence_start: 12.5',
    '[silencedetect] silence_end: 15.2 | silence_duration: 2.7',
  ].join('\n'));

  assert.deepEqual(silences, [{ start: 12.5, end: 15.2, duration: 2.7 }]);
});

test('audio blocks snap to nearby silence and skip long pauses', () => {
  const blocks = buildAudioBlocks(650, [
    { start: 292, end: 305, duration: 13 },
    { start: 620, end: 622, duration: 2 },
  ]);

  assert.deepEqual(blocks, [
    { start: 0, end: 292.5 },
    { start: 304.5, end: 621 },
    { start: 621, end: 650 },
  ]);
});

test('resume keeps only completed blocks with matching source identity', () => {
  const blocks = [{ start: 0, end: 300 }, { start: 300, end: 600 }];
  const partial = {
    source: { path: '/meeting.mp4', size: 42, modifiedMs: 123 },
    blocks: [
      { start: 0, end: 300, transcript: 'Done', chunks: [] },
    ],
  };

  assert.deepEqual(resumeCompletedBlocks(blocks, partial, partial.source), partial.blocks);
  assert.deepEqual(resumeCompletedBlocks(blocks, partial, { ...partial.source, size: 43 }), []);
});

test('timestamps include hours only after the recording reaches one hour', () => {
  assert.equal(formatTranscriptTimestamp(65, 600), '[01:05]');
  assert.equal(formatTranscriptTimestamp(3665, 3700), '[1:01:05]');
});
