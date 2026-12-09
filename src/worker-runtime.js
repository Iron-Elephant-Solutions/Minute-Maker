function receiveWorkerRequest(parentPort = process.parentPort) {
  if (parentPort) {
    return new Promise((resolve) => {
      parentPort.once('message', (event) => resolve(event?.data ?? event));
    });
  }

  return new Promise((resolve, reject) => {
    const chunks = [];
    process.stdin.on('data', (chunk) => chunks.push(chunk));
    process.stdin.on('error', reject);
    process.stdin.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (error) {
        reject(error);
      }
    });
  });
}

function sendWorkerMessage(parentPort, message) {
  if (parentPort) parentPort.postMessage(message);
  else process.stdout.write(`${JSON.stringify(message)}\n`);
}

module.exports = { receiveWorkerRequest, sendWorkerMessage };
