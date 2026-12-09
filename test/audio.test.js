const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const ffmpegPath = require('ffmpeg-static');
const { extractAudio, readPcm16Wav } = require('../src/audio');

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args);
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(stderr));
    });
  });
}

test('extractAudio produces 16 kHz mono 16-bit PCM WAV', async (context) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'minute-maker-audio-'));
  context.after(() => fs.rm(directory, { recursive: true, force: true }));
  const videoPath = path.join(directory, 'sample.mp4');
  const outputDirectory = path.join(directory, 'output');

  await run(ffmpegPath, [
    '-y',
    '-f', 'lavfi', '-i', 'color=c=black:s=320x180:d=0.5',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.5',
    '-c:v', 'mpeg4',
    '-c:a', 'aac',
    '-shortest',
    videoPath,
  ]);

  const extraction = await extractAudio(videoPath, outputDirectory);
  const wav = await fs.readFile(extraction.audioPath);

  assert.equal(path.basename(extraction.audioPath), 'audio.wav');
  assert.ok(extraction.durationSeconds >= 0.45);
  assert.ok(Array.isArray(extraction.silences));
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
  assert.equal(wav.readUInt16LE(22), 1, 'channel count');
  assert.equal(wav.readUInt32LE(24), 16000, 'sample rate');
  assert.equal(wav.readUInt16LE(34), 16, 'bits per sample');
  assert.ok(wav.length > 44, 'audio payload');
  const range = await readPcm16Wav(extraction.audioPath, 0.1, 0.3);
  assert.equal(range.length, 3200);
});

test('extractAudio accepts an audio-only input', async (context) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'minute-maker-audio-only-'));
  context.after(() => fs.rm(directory, { recursive: true, force: true }));
  const audioInputPath = path.join(directory, 'sample.mp3');
  const outputDirectory = path.join(directory, 'output');

  await run(ffmpegPath, [
    '-y',
    '-f', 'lavfi', '-i', 'sine=frequency=880:duration=0.5',
    '-c:a', 'libmp3lame',
    audioInputPath,
  ]);

  const extraction = await extractAudio(audioInputPath, outputDirectory);
  const wav = await fs.readFile(extraction.audioPath);

  assert.equal(path.basename(extraction.audioPath), 'audio.wav');
  assert.ok(wav.length > 44, 'audio payload');
});

test('extractAudio reports a friendly error when the input has no audio', async (context) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'minute-maker-no-audio-'));
  context.after(() => fs.rm(directory, { recursive: true, force: true }));
  const videoPath = path.join(directory, 'silent.mp4');
  const outputDirectory = path.join(directory, 'output');

  await run(ffmpegPath, [
    '-y',
    '-f', 'lavfi', '-i', 'color=c=black:s=320x180:d=0.5',
    '-c:v', 'mpeg4',
    videoPath,
  ]);

  await assert.rejects(
    () => extractAudio(videoPath, outputDirectory),
    /This file has no audio track\./,
  );
});
