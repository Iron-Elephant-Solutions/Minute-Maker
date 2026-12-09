const path = require('node:path');
const {
  buildOverviewMessages,
  generateChunkMinutes,
  mergeChunkMarkdown,
  normalizeMinutesMarkdown,
  splitTranscriptChunks,
} = require('./minutes');
const { minutesFingerprint, readMinutesPartial, writeMinutesPartial } = require('./minutes-partial');
const { receiveWorkerRequest, sendWorkerMessage } = require('./worker-runtime');

const port = process.parentPort;

function send(message) {
  sendWorkerMessage(port, message);
}

async function main() {
  const request = await receiveWorkerRequest(port);
  send({ type: 'stage', stage: 'loading model runtime' });
  const { pipeline, env } = await import('@huggingface/transformers');
  env.cacheDir = request.cacheDir;

  send({ type: 'stage', stage: 'loading minutes model' });
  const generator = await pipeline(
    'text-generation',
    request.modelId ?? 'onnx-community/Qwen2.5-1.5B-Instruct',
    {
      device: 'cpu',
      dtype: 'q4',
      session_options: request.sessionOptions,
      progress_callback: (item) => {
        if (item.status === 'progress') {
          send({
            type: 'progress',
            payload: {
              stage: 'minutes-model',
              percent: item.progress,
              message: `Preparing minutes AI: ${item.file ?? 'model file'}`,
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

  const transcriptChunks = splitTranscriptChunks(request.transcript, 800);

  const partialPath = path.join(request.outputDirectory, 'minutes.partial.json');
  const fingerprint = minutesFingerprint(request.transcript, request.event);
  const partial = await readMinutesPartial(partialPath, fingerprint);
  const completed = new Map(partial.completed.map((item) => [item.index, item.markdown]));
  const totalStages = transcriptChunks.length + 1;

  for (let index = 0; index < transcriptChunks.length; index += 1) {
    if (completed.has(index)) continue;
    send({ type: 'stage', stage: 'drafting minutes' });
    send({
      type: 'progress',
      payload: {
        stage: 'minutes',
        percent: completed.size / totalStages * 100,
        message: `Drafting minutes section ${index + 1} of ${transcriptChunks.length}...`,
      },
    });
    const markdown = await generateChunkMinutes(
      (messages) => generateMarkdown(generator, messages, 1100),
      transcriptChunks[index],
      request.event,
      index,
      transcriptChunks.length,
    );
    completed.set(index, markdown);
    await writeMinutesPartial(partialPath, { fingerprint, completed: [...completed.entries()].map(([chunkIndex, chunkMarkdown]) => ({
      index: chunkIndex,
      markdown: chunkMarkdown,
    })) });
    send({
      type: 'progress',
      payload: {
        stage: 'minutes',
        percent: completed.size / totalStages * 100,
        message: `Completed minutes section ${completed.size} of ${transcriptChunks.length}.`,
      },
    });
  }

  const ordered = transcriptChunks.map((_chunk, index) => completed.get(index));
  const merged = mergeChunkMarkdown(ordered);
  send({ type: 'stage', stage: 'writing overview' });
  send({
    type: 'progress',
    payload: {
      stage: 'minutes-overview',
      percent: transcriptChunks.length / totalStages * 100,
      message: 'Writing the final overview...',
    },
  });
  const overview = await generateMarkdown(generator, buildOverviewMessages(merged), 180);
  const markdown = normalizeMinutesMarkdown(`${overview}\n\n${merged}`, request.event);
  send({ type: 'result', result: markdown });
}

async function generateMarkdown(generator, messages, maxNewTokens) {
  const generated = await generator(messages, {
    max_new_tokens: maxNewTokens,
    do_sample: false,
  });
  const generatedText = generated?.[0]?.generated_text;
  const markdown = Array.isArray(generatedText)
    ? generatedText.filter((message) => message.role === 'assistant').at(-1)?.content
    : generatedText;
  if (typeof markdown !== 'string' || !markdown.trim()) {
    throw new Error('The local AI did not return a minutes draft.');
  }
  return markdown;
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
