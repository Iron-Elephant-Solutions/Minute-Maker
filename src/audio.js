const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs/promises');
// spawn cannot execute binaries inside app.asar.
const ffmpegPath = require('ffmpeg-static')
  ?.replace(`${path.sep}app.asar${path.sep}`, `${path.sep}app.asar.unpacked${path.sep}`);
const { parseSilenceLog } = require('./transcription-plan');

async function extractAudio(videoPath, outputDirectory, onProgress, signal) {
  if (!ffmpegPath) {
    throw new Error('The bundled ffmpeg executable could not be found.');
  }

  await fs.mkdir(outputDirectory, { recursive: true });
  const audioPath = path.join(outputDirectory, 'audio.wav');
  let stderr = '';

  await new Promise((resolve, reject) => {
    const process = spawn(ffmpegPath, [
      '-nostdin',
      '-y',
      '-i', videoPath,
      '-vn',
      '-af', 'silencedetect=noise=-35dB:d=0.7',
      '-ac', '1',
      '-ar', '16000',
      '-c:a', 'pcm_s16le',
      audioPath,
    ], { signal });

    process.stderr.on('data', (chunk) => {
      const text = chunk.toString();
      stderr += text;
      const matches = [...text.matchAll(/time=(\d{2}:\d{2}:\d{2}\.\d{2})/g)];
      const latest = matches.at(-1);
      if (latest) {
        const seconds = parseTimecode(latest[1]);
        const duration = stderr.match(/Duration:\s*(\d{2}:\d{2}:\d{2}\.\d{2})/);
        const durationSeconds = duration ? parseTimecode(duration[1]) : null;
        onProgress?.({
          time: latest[1],
          seconds,
          percent: durationSeconds ? Math.min(100, seconds / durationSeconds * 100) : null,
        });
      }
    });
    process.on('error', reject);
    process.on('close', (code) => {
      if (code === 0) {
        resolve();
        return;
      }
      if (/does not contain any stream|matches no streams|no audio stream/i.test(stderr)) {
        reject(new Error('This file has no audio track.'));
        return;
      }
      reject(new Error(stderr.split('\n').filter(Boolean).slice(-4).join('\n') || `ffmpeg exited with code ${code}`));
    });
  });

  const durationText = stderr.match(/Duration:\s*(\d{2}:\d{2}:\d{2}\.\d{2})/)?.[1];
  return {
    audioPath,
    durationSeconds: durationText ? parseTimecode(durationText) : await getWavDuration(audioPath),
    silences: parseSilenceLog(stderr),
  };
}

function parseTimecode(value) {
  const [hours, minutes, seconds] = value.split(':').map(Number);
  return hours * 3600 + minutes * 60 + seconds;
}

async function inspectPcm16Wav(audioPath) {
  const file = await fs.open(audioPath, 'r');
  try {
    const stat = await file.stat();
    const header = Buffer.alloc(12);
    await file.read(header, 0, header.length, 0);
    if (header.toString('ascii', 0, 4) !== 'RIFF' || header.toString('ascii', 8, 12) !== 'WAVE') {
      throw new Error('The extracted audio is not a valid WAV file.');
    }

    let offset = 12;
    let format;
    let data;
    while (offset + 8 <= stat.size) {
      const chunkHeader = Buffer.alloc(8);
      await file.read(chunkHeader, 0, chunkHeader.length, offset);
      const chunkId = chunkHeader.toString('ascii', 0, 4);
      const chunkSize = chunkHeader.readUInt32LE(4);
      const chunkStart = offset + 8;
      if (chunkId === 'fmt ') {
        const formatData = Buffer.alloc(Math.min(chunkSize, 16));
        await file.read(formatData, 0, formatData.length, chunkStart);
        format = {
          encoding: formatData.readUInt16LE(0),
          channels: formatData.readUInt16LE(2),
          sampleRate: formatData.readUInt32LE(4),
          bitsPerSample: formatData.readUInt16LE(14),
        };
      } else if (chunkId === 'data') {
        data = { offset: chunkStart, size: chunkSize };
      }
      if (format && data) break;
      offset = chunkStart + chunkSize + (chunkSize % 2);
    }

    if (!format || !data) throw new Error('The WAV file is missing audio data.');
    if (format.encoding !== 1 || format.channels !== 1 || format.sampleRate !== 16000 || format.bitsPerSample !== 16) {
      throw new Error('Whisper requires 16 kHz mono 16-bit PCM audio.');
    }
    return { ...format, ...data, durationSeconds: data.size / (format.sampleRate * 2) };
  } finally {
    await file.close();
  }
}

async function readPcm16Wav(audioPath, startSeconds = 0, endSeconds = Infinity) {
  const metadata = await inspectPcm16Wav(audioPath);
  const startSample = Math.max(0, Math.floor(startSeconds * metadata.sampleRate));
  const endSample = Math.min(
    metadata.size / 2,
    Number.isFinite(endSeconds) ? Math.ceil(endSeconds * metadata.sampleRate) : metadata.size / 2,
  );
  const byteLength = Math.max(0, (endSample - startSample) * 2);
  const buffer = Buffer.alloc(byteLength);
  const file = await fs.open(audioPath, 'r');
  try {
    await file.read(buffer, 0, byteLength, metadata.offset + startSample * 2);
  } finally {
    await file.close();
  }

  const samples = new Float32Array(byteLength / 2);
  for (let index = 0; index < samples.length; index += 1) {
    samples[index] = buffer.readInt16LE(index * 2) / 32768;
  }
  return samples;
}

async function getWavDuration(audioPath) {
  return (await inspectPcm16Wav(audioPath)).durationSeconds;
}

module.exports = { extractAudio, inspectPcm16Wav, readPcm16Wav };
