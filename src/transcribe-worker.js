const fs = require('node:fs/promises');
const path = require('node:path');
const { readPcm16Wav } = require('./audio');
const { formatTranscriptTimestamp, resumeCompletedBlocks } = require('./transcription-plan');
const { receiveWorkerRequest, sendWorkerMessage } = require('./worker-runtime');

const port = process.parentPort;

function send(message) {
  sendWorkerMessage(port, message);
}

async function main() {
  const request = await receiveWorkerRequest(port);
  const { pipeline, env } = await import('@huggingface/transformers');
  env.cacheDir = request.cacheDir;
  const recognizer = await pipeline(
    'automatic-speech-recognition',
    request.modelId ?? 'Xenova/whisper-tiny.en',
    {
      device: 'cpu',
      dtype: 'q8',
      progress_callback: (item) => {
        if (item.status === 'progress') {
          send({
            type: 'progress',
            payload: {
              stage: 'model',
              percent: item.progress,
              message: `Preparing Whisper: ${item.file ?? 'model file'}`,
            },
          });
        }
      },
    },
  );

  if (request.probe) {
    send({ type: 'ready', result: { ready: true, runtime: workerRuntime() } });
    return;
  }

  const partialPath = path.join(request.outputDirectory, 'transcript.partial.json');
  const partial = await readPartial(partialPath);
  const completed = resumeCompletedBlocks(request.blocks, partial, request.source);
  const results = new Map(completed.map((block) => [blockKey(block), block]));
  let audioSecondsDone = completed.reduce((total, block) => total + block.end - block.start, 0);

  for (const block of request.blocks) {
    if (results.has(blockKey(block))) continue;
    send({
      type: 'progress',
      payload: {
        stage: 'transcription',
        percent: request.durationSeconds ? audioSecondsDone / request.durationSeconds * 100 : null,
        message: `Transcribing ${formatClock(block.start)} of ${formatClock(request.durationSeconds)}...`,
      },
    });
    const audio = await readPcm16Wav(request.audioPath, block.start, block.end);
    const recognition = await recognizer(audio, {
      chunk_length_s: 30,
      stride_length_s: 5,
      return_timestamps: true,
    });
    const chunks = (Array.isArray(recognition.chunks) ? recognition.chunks : []).map((chunk) => ({
      ...chunk,
      timestamp: Array.isArray(chunk.timestamp)
        ? chunk.timestamp.map((value) => typeof value === 'number' ? value + block.start : value)
        : chunk.timestamp,
    }));
    const transcript = chunks.length
      ? chunks
        .map((chunk) => `${formatTranscriptTimestamp(chunk.timestamp?.[0], request.durationSeconds)} ${chunk.text.trim()}`)
        .join('\n\n')
      : formatUntimestampedText(recognition.text);
    const result = { ...block, transcript, chunks };
    results.set(blockKey(block), result);
    audioSecondsDone += block.end - block.start;
    await writePartial(partialPath, {
      source: request.source,
      durationSeconds: request.durationSeconds,
      blocks: [...results.values()].sort((left, right) => left.start - right.start),
    });
    send({
      type: 'progress',
      payload: {
        stage: 'transcription',
        percent: request.durationSeconds ? Math.min(100, audioSecondsDone / request.durationSeconds * 100) : null,
        message: `Transcribed ${formatClock(Math.min(block.end, request.durationSeconds))} of ${formatClock(request.durationSeconds)}.`,
      },
    });
  }

  const completedBlocks = [...results.values()].sort((left, right) => left.start - right.start);
  send({
    type: 'result',
    result: {
      transcript: completedBlocks.map((block) => block.transcript).filter(Boolean).join('\n\n'),
      chunks: completedBlocks.flatMap((block) => block.chunks ?? []),
    },
  });
}

async function readPartial(partialPath) {
  try {
    return JSON.parse(await fs.readFile(partialPath, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return null;
    throw error;
  }
}

async function writePartial(partialPath, partial) {
  await fs.writeFile(partialPath, JSON.stringify(partial));
}

function formatUntimestampedText(value) {
  return String(value ?? '').trim();
}

function formatClock(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const minutes = Math.floor(total / 60);
  const remainder = (total % 60).toString().padStart(2, '0');
  return `${minutes}:${remainder}`;
}

function blockKey(block) {
  return `${Math.round(block.start * 1000) / 1000}:${Math.round(block.end * 1000) / 1000}`;
}

function workerRuntime() {
  if (process.parentPort) return 'utility';
  if (process.env.ELECTRON_RUN_AS_NODE === '1') return 'electron-node';
  return 'portable-node';
}

main().catch((error) => {
  send({ type: 'error', message: error instanceof Error ? error.message : String(error) });
  process.exitCode = 1;
});
