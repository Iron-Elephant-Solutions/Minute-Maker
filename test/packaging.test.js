const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function normalizeWorkflow(text) {
  return text.replace(/\r\n/g, '\n');
}

async function readReleaseWorkflow() {
  return normalizeWorkflow(await fs.readFile(path.join(__dirname, '..', '.github', 'workflows', 'release.yml'), 'utf8'));
}

test('release workflow parsing accepts Windows and Unix line endings', () => {
  for (const newline of ['\n', '\r\n']) {
    const workflow = ['jobs:', '      - name: Create or update draft release', '        env:', '          GH_REPO: ${{ github.repository }}'].join(newline);
    const releaseStep = normalizeWorkflow(workflow).split('      - name: Create or update draft release\n')[1];
    assert.match(releaseStep, /GH_REPO: \$\{\{ github\.repository \}\}/);
  }
});

test('release validates every platform before building and limits post-build tests', async () => {
  const workflow = await readReleaseWorkflow();
  const validation = workflow.split('  validate:\n')[1].split('  build:\n')[0];
  const buildJob = workflow.split('  build:\n')[1].split('  release:\n')[0];
  assert.match(validation, /os: \[ubuntu-latest, windows-latest, macos-latest\]/);
  assert.match(validation, /runs-on: \$\{\{ matrix\.os \}\}/);
  assert.match(validation, /run: pnpm test/);
  assert.match(buildJob, /needs: validate/);
  assert.match(buildJob, /TEST_PACKAGED_WORKER: '1'\s+run: node --test --test-name-pattern="packaged portable Node loads the model dependencies" test\/packaging\.test\.js/);
});

test('packaging uses ASAR, platform ONNX filters, per-user NSIS, and an icon', async () => {
  const packageJson = JSON.parse(await fs.readFile(path.join(__dirname, '..', 'package.json'), 'utf8'));
  const { build } = packageJson;

  assert.equal(packageJson.name, 'minute-maker');
  assert.equal(build.productName, 'Minute Maker');
  assert.equal(build.appId, 'com.minutemaker.desktop');
  assert.equal(build.asar, true);
  assert.ok(build.asarUnpack.includes('node_modules/**'));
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

test('packaged portable Node loads the model dependencies', { skip: !process.env.TEST_PACKAGED_WORKER }, async () => {
  const dist = path.join(__dirname, '..', 'dist');
  let resources;
  if (process.platform === 'darwin') {
    const macDirectory = (await fs.readdir(dist)).find((name) => name === 'mac' || name.startsWith('mac-'));
    assert.ok(macDirectory, 'macOS app bundle not found');
    resources = path.join(dist, macDirectory, 'Minute Maker.app', 'Contents', 'Resources');
  } else {
    resources = path.join(dist, process.platform === 'win32' ? 'win-unpacked' : 'linux-unpacked', 'resources');
  }
  const root = path.join(resources, 'app.asar.unpacked');
  const node = path.join(root, 'node_modules', 'node', 'bin', process.platform === 'win32' ? 'node.exe' : 'node');
  const script = `
    const path = require('node:path');
    const sharpPath = require.resolve('sharp');
    const detectLibcPath = require.resolve('detect-libc', { paths: [path.dirname(sharpPath)] });
    if (!sharpPath.startsWith(process.cwd() + path.sep) || !detectLibcPath.startsWith(process.cwd() + path.sep)) {
      throw new Error('Model dependencies resolved outside the packaged app');
    }
    require('sharp');
    import('@huggingface/transformers').then(({ pipeline }) => {
      if (typeof pipeline !== 'function') throw new Error('Model pipeline is unavailable');
    }).catch((error) => { console.error(error); process.exitCode = 1; });
  `;
  const result = spawnSync(node, ['-e', script], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, NODE_PATH: '' },
  });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
});

test('macOS release builds use ad-hoc signing only when no certificate is configured', async () => {
  const workflow = await readReleaseWorkflow();
  assert.match(workflow, /if \[\[ -z "\$CSC_LINK" \]\]; then\s+unset CSC_LINK\s+export CSC_IDENTITY_AUTO_DISCOVERY=false\s+pnpm run dist --publish never -c\.mac\.identity=- -c\.mac\.hardenedRuntime=false\s+else\s+pnpm run dist --publish never\s+fi/);
});

test('release commands identify the repository without a checkout', async () => {
  const workflow = await readReleaseWorkflow();
  const releaseStep = workflow.split('      - name: Create or update draft release\n')[1];
  assert.match(releaseStep, /GH_REPO: \$\{\{ github\.repository \}\}/);
});

test('release checksums require all platform installers', { skip: process.platform === 'win32' }, async (context) => {
  const workflow = await readReleaseWorkflow();
  const checksumStep = workflow.split('      - name: Generate checksums\n')[1].split('      - name: Create or update draft release\n')[0];
  const script = checksumStep.split('        run: |\n')[1].split('\n').map((line) => line.slice(10)).join('\n');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'minute-maker-release-test-'));
  context.after(() => fs.rm(directory, { recursive: true, force: true }));
  const releaseDirectory = path.join(directory, 'release-files');
  await fs.mkdir(releaseDirectory);
  await fs.writeFile(path.join(releaseDirectory, 'mac.dmg'), 'mac');
  const run = () => spawnSync('bash', ['-e', '-c', script], {
    cwd: directory,
    encoding: 'utf8',
    env: { PATH: '/usr/bin:/bin:/sbin' },
  });
  const incomplete = run();
  assert.equal(incomplete.status, 1);
  assert.match(incomplete.stderr, /Missing one or more platform installers/);
  await fs.writeFile(path.join(releaseDirectory, 'windows.exe'), 'windows');
  await fs.writeFile(path.join(releaseDirectory, 'linux.AppImage'), 'linux');
  const complete = run();
  assert.equal(complete.status, 0, complete.stderr);
  const checksums = await fs.readFile(path.join(releaseDirectory, 'SHA256SUMS.txt'), 'utf8');
  for (const filename of ['mac.dmg', 'windows.exe', 'linux.AppImage']) assert.match(checksums, new RegExp(filename.replace('.', '\\.')));
});

test('release script creates drafts, updates drafts, and protects published releases', { skip: process.platform === 'win32' }, async () => {
  const workflow = await readReleaseWorkflow();
  const releaseStep = workflow.split('      - name: Create or update draft release\n')[1];
  assert.ok(releaseStep);
  const script = releaseStep.split('        run: |\n')[1].split('\n').map((line) => line.slice(10)).join('\n');
  const stub = `
    gh() {
      if [[ "$1" == 'api' ]]; then
        [[ "$2" == "repos/owner/repo/commits/tags/v0.0.1" ]] || return 2
        if [[ "$SCENARIO" == 'stale' ]]; then printf 'other-commit\\n'; else printf 'built-commit\\n'; fi
        return 0
      fi
      case "$1 $2" in
        'release view')
          case "$SCENARIO" in
            missing) return 1 ;;
            draft) printf 'true\\n' ;;
            published) printf 'false\\n' ;;
          esac ;;
        'release create') printf 'CREATE %s\\n' "$*" ;;
        'release upload') printf 'UPLOAD %s\\n' "$*" ;;
        *) return 2 ;;
      esac
    }
  `;
  function runScenario(scenario) {
    return spawnSync('bash', ['-e', '-c', `${stub}\n${script}`], {
      encoding: 'utf8',
      env: { PATH: '/usr/bin:/bin', GH_REPO: 'owner/repo', GITHUB_REF_NAME: 'v0.0.1', GITHUB_SHA: 'built-commit', SCENARIO: scenario },
    });
  }
  const missing = runScenario('missing');
  assert.equal(missing.status, 0, missing.stderr);
  assert.match(missing.stdout, /CREATE .*--draft.*--verify-tag/);
  const draft = runScenario('draft');
  assert.equal(draft.status, 0, draft.stderr);
  assert.match(draft.stdout, /UPLOAD .*--clobber/);
  const published = runScenario('published');
  assert.equal(published.status, 1);
  assert.match(published.stdout, /Refusing to overwrite/);
  assert.doesNotMatch(published.stdout, /UPLOAD|CREATE/);
  const stale = runScenario('stale');
  assert.equal(stale.status, 1);
  assert.match(stale.stderr, /tag no longer points to the commit/);
  assert.doesNotMatch(stale.stdout, /UPLOAD|CREATE/);
});
