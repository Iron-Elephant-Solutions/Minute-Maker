const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');

test('packaging uses ASAR, platform ONNX filters, per-user NSIS, and an icon', async () => {
  const packageJson = JSON.parse(await fs.readFile(path.join(__dirname, '..', 'package.json'), 'utf8'));
  const { build } = packageJson;

  assert.equal(packageJson.name, 'minute-maker');
  assert.equal(build.productName, 'Minute Maker');
  assert.equal(build.appId, 'com.minutemaker.desktop');
  assert.equal(build.asar, true);
  assert.match(build.asarUnpack.join('\n'), /node\/\*\*/);
  assert.match(build.mac.files.join('\n'), /onnxruntime-web/);
  assert.match(build.mac.files.join('\n'), /win32/);
  assert.match(build.win.files.join('\n'), /darwin/);
  assert.match(build.linux.files.join('\n'), /win32/);
  assert.equal(build.win.target[0].arch[0], 'x64');
  assert.equal(build.nsis.perMachine, false);
  assert.equal(build.nsis.allowElevation, false);
  assert.equal(build.mac.icon, 'assets/icon.png');
  assert.equal(build.win.icon, 'assets/icon.png');
  assert.equal(build.linux.icon, 'assets/icon.png');
  await fs.access(path.join(__dirname, '..', build.mac.icon));
});

test('unsigned macOS release builds unset the empty signing certificate', async () => {
  const workflow = await fs.readFile(path.join(__dirname, '..', '.github', 'workflows', 'release.yml'), 'utf8');
  assert.match(workflow, /if \[\[ -z "\$CSC_LINK" \]\]; then\s+unset CSC_LINK\s+export CSC_IDENTITY_AUTO_DISCOVERY=false\s+fi/);
});
