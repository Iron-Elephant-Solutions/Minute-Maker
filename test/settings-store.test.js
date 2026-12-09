const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createCipheriv, createDecipheriv, randomBytes } = require('node:crypto');
const { createSettingsStore, createSettingsManager } = require('../src/settings-store');

function secureStorage() {
  const key = randomBytes(32);
  return {
    isAsyncEncryptionAvailable: async () => true,
    getSelectedStorageBackend: () => 'keychain',
    async encryptStringAsync(value) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
      return Buffer.concat([Buffer.from('v11'), iv, cipher.getAuthTag(), encrypted]);
    },
    async decryptStringAsync(value) {
      const cipher = createDecipheriv('aes-256-gcm', key, value.subarray(3, 15));
      cipher.setAuthTag(value.subarray(15, 31));
      return { result: Buffer.concat([cipher.update(value.subarray(31)), cipher.final()]).toString('utf8'), shouldReEncrypt: false };
    },
  };
}

async function fixture(context) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'tor-settings-test-'));
  context.after(() => fs.rm(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, 'settings.json');
  const storage = secureStorage();
  return { directory, filePath, storage, store: createSettingsStore(filePath, storage) };
}

const settings = { recipient: 'recipient@example.test', host: 'smtp.example.test', username: 'test-user', password: 'synthetic-test-password', formats: ['pdf'] };

test('SMTP settings round-trip encrypted with restrictive permissions', async (context) => {
  const { directory, filePath, storage, store } = await fixture(context);
  const normalized = await store.save(settings);
  const contents = await fs.readFile(filePath, 'utf8');
  for (const value of [settings.recipient, settings.host, settings.username, settings.password]) {
    assert.equal(contents.includes(value), false);
  }
  assert.deepEqual(await createSettingsStore(filePath, storage).load(), normalized);
  assert.deepEqual(await fs.readdir(directory), ['settings.json']);
  if (process.platform !== 'win32') assert.equal((await fs.stat(filePath)).mode & 0o777, 0o600);
});

test('legacy plaintext settings migrate without losing values', async (context) => {
  const { filePath, store } = await fixture(context);
  await fs.writeFile(filePath, JSON.stringify(settings));
  const migrated = await store.load();
  assert.equal(migrated.password, settings.password);
  assert.equal(migrated.host, settings.host);
  assert.equal((await fs.readFile(filePath, 'utf8')).includes(settings.password), false);
  assert.deepEqual(await store.load(), migrated);
});

test('unavailable storage and the Linux fallback never save settings', async (context) => {
  const { filePath, storage } = await fixture(context);
  for (const unavailable of [
    { ...storage, isAsyncEncryptionAvailable: async () => false },
    { ...storage, encryptStringAsync: async () => Buffer.from('v10fallback') },
  ]) {
    const store = createSettingsStore(filePath, unavailable, 'linux');
    await assert.rejects(store.save(settings), /Secure system storage is unavailable/);
    await assert.rejects(fs.access(filePath), { code: 'ENOENT' });
  }
});

test('Linux accepts the async secret service and portal providers', async (context) => {
  const { filePath, storage } = await fixture(context);
  for (const prefix of ['v11', 'v12']) {
    const provider = {
      ...storage,
      async encryptStringAsync(value) { return Buffer.concat([Buffer.from(prefix), await storage.encryptStringAsync(value)]); },
      async decryptStringAsync(value) { return storage.decryptStringAsync(value.subarray(3)); },
    };
    const store = createSettingsStore(filePath, provider, 'linux');
    await store.save(settings);
    assert.equal((await store.load()).password, settings.password);
  }
});

test('rotated credentials are re-encrypted without changing their values', async (context) => {
  const { filePath, storage, store } = await fixture(context);
  await store.save(settings);
  const original = await fs.readFile(filePath, 'utf8');
  const rotated = createSettingsStore(filePath, {
    ...storage,
    async decryptStringAsync(value) { return { ...await storage.decryptStringAsync(value), shouldReEncrypt: true }; },
  });
  assert.equal((await rotated.load()).password, settings.password);
  assert.notEqual(await fs.readFile(filePath, 'utf8'), original);
});

test('failed key rotation leaves the original ciphertext intact', async (context) => {
  const { filePath, storage, store } = await fixture(context);
  await store.save(settings);
  const original = await fs.readFile(filePath, 'utf8');
  const rotated = createSettingsStore(filePath, {
    ...storage,
    async decryptStringAsync(value) { return { ...await storage.decryptStringAsync(value), shouldReEncrypt: true }; },
    async encryptStringAsync(value) {
      if (value === 'minute-maker-storage-check') return storage.encryptStringAsync(value);
      throw new Error('Synthetic encryption failure');
    },
  });
  await assert.rejects(rotated.load(), /Could not encrypt/);
  assert.equal(await fs.readFile(filePath, 'utf8'), original);
});

test('decryption failures and corrupt files do not silently reset settings', async (context) => {
  const { filePath, store } = await fixture(context);
  await store.save(settings);
  const original = await fs.readFile(filePath, 'utf8');
  await assert.rejects(createSettingsStore(filePath, secureStorage()).load(), /Could not decrypt/);
  assert.equal(await fs.readFile(filePath, 'utf8'), original);
  await fs.writeFile(filePath, '{invalid');
  await assert.rejects(store.load(), /invalid.*not been overwritten/);
  assert.equal(await fs.readFile(filePath, 'utf8'), '{invalid');
});

test('new installs can load defaults without a configured credential store', async (context) => {
  const { filePath } = await fixture(context);
  const store = createSettingsStore(filePath, { isAsyncEncryptionAvailable: async () => false });
  assert.equal((await store.load()).password, '');
  await assert.rejects(fs.access(filePath), { code: 'ENOENT' });
});

test('failed encryption cannot overwrite existing settings or create plaintext temporary files', async (context) => {
  const { directory, filePath, storage, store } = await fixture(context);
  await store.save(settings);
  const original = await fs.readFile(filePath, 'utf8');
  const unavailable = createSettingsStore(filePath, { ...storage, isAsyncEncryptionAvailable: async () => false });
  await assert.rejects(unavailable.load(), /Secure system storage is unavailable/);
  const broken = createSettingsStore(filePath, {
    ...storage,
    async encryptStringAsync(value) {
      if (value === 'minute-maker-storage-check') return storage.encryptStringAsync(value);
      throw new Error('Synthetic encryption failure');
    },
  });
  await assert.rejects(broken.save(settings), /Could not encrypt SMTP settings/);
  assert.equal(await fs.readFile(filePath, 'utf8'), original);
  assert.deepEqual(await fs.readdir(directory), ['settings.json']);
});

test('unavailable storage reports failed migration without losing legacy values', async (context) => {
  const { filePath, storage } = await fixture(context);
  const legacy = JSON.stringify(settings);
  await fs.writeFile(filePath, legacy);
  const store = createSettingsStore(filePath, { ...storage, isAsyncEncryptionAvailable: async () => false });
  await assert.rejects(store.load(), /Secure system storage is unavailable/);
  assert.equal(await fs.readFile(filePath, 'utf8'), legacy);
});

test('preferences survive restart while unavailable credentials remain session-only', async (context) => {
  const { directory, filePath, storage } = await fixture(context);
  const preferencesPath = path.join(directory, 'preferences.json');
  const unavailable = { ...storage, isAsyncEncryptionAvailable: async () => false };
  const manager = createSettingsManager(filePath, preferencesPath, unavailable);
  assert.equal((await manager.save(settings)).sessionOnly, true);
  assert.equal((await manager.load()).password, settings.password);
  for (const value of [settings.recipient, settings.host, settings.username, settings.password]) {
    assert.equal((await fs.readFile(preferencesPath, 'utf8')).includes(value), false);
  }
  const restarted = await createSettingsManager(filePath, preferencesPath, unavailable).load();
  assert.equal(restarted.host, '');
  assert.equal(restarted.password, '');
  assert.match(restarted.credentialIssue, /Enter the SMTP settings again/);
  assert.deepEqual(restarted.formats, ['pdf']);
  await assert.rejects(fs.access(filePath), { code: 'ENOENT' });
});

test('unreadable credentials are preserved until explicitly replaced', async (context) => {
  const { directory, filePath, storage, store } = await fixture(context);
  const preferencesPath = path.join(directory, 'preferences.json');
  await store.save(settings);
  const original = await fs.readFile(filePath, 'utf8');
  const replacementStorage = secureStorage();
  const manager = createSettingsManager(filePath, preferencesPath, replacementStorage);
  assert.match((await manager.load()).credentialIssue, /Could not decrypt/);
  assert.equal((await manager.save(settings)).sessionOnly, true);
  assert.equal(await fs.readFile(filePath, 'utf8'), original);
  assert.equal((await manager.save(settings, { replaceCredentials: true })).sessionOnly, false);
  assert.equal((await createSettingsManager(filePath, preferencesPath, replacementStorage).load()).password, settings.password);
});

test('changing SMTP account never reuses a saved password after restart', async (context) => {
  const { directory, filePath, storage, store } = await fixture(context);
  const preferencesPath = path.join(directory, 'preferences.json');
  await store.save(settings);
  const unavailable = { ...storage, isAsyncEncryptionAvailable: async () => false };
  await createSettingsManager(filePath, preferencesPath, unavailable).save({ ...settings, username: 'other-user' });
  const loaded = await createSettingsManager(filePath, preferencesPath, storage).load();
  assert.equal(loaded.password, '');
  assert.match(loaded.credentialIssue, /Enter the SMTP settings again/);
});

test('a session-only password change never restores the old password on restart', async (context) => {
  const { directory, filePath, storage, store } = await fixture(context);
  const preferencesPath = path.join(directory, 'preferences.json');
  await store.save(settings);
  const unavailable = { ...storage, isAsyncEncryptionAvailable: async () => false };
  await createSettingsManager(filePath, preferencesPath, unavailable).save({ ...settings, password: 'new-session-password' });
  const loaded = await createSettingsManager(filePath, preferencesPath, storage).load();
  assert.equal(loaded.password, '');
  assert.match(loaded.credentialIssue, /Enter the SMTP settings again/);
});

test('export preferences can be saved without a password or credential store', async (context) => {
  const { directory, filePath } = await fixture(context);
  const preferencesPath = path.join(directory, 'preferences.json');
  const unavailable = { isAsyncEncryptionAvailable: async () => false };
  const manager = createSettingsManager(filePath, preferencesPath, unavailable);
  const result = await manager.save({ formats: ['pdf'] });
  assert.equal(result.credentialIssue, '');
  assert.deepEqual((await manager.load()).formats, ['pdf']);
  await assert.rejects(fs.access(filePath), { code: 'ENOENT' });
});

test('passwordless SMTP settings remain session-only without a credential store', async (context) => {
  const { directory, filePath } = await fixture(context);
  const preferencesPath = path.join(directory, 'preferences.json');
  const unavailable = { isAsyncEncryptionAvailable: async () => false };
  const manager = createSettingsManager(filePath, preferencesPath, unavailable);
  assert.equal((await manager.save({ ...settings, password: '' })).sessionOnly, true);
  assert.equal((await manager.load()).host, settings.host);
  const loaded = await createSettingsManager(filePath, preferencesPath, unavailable).load();
  assert.equal(loaded.host, '');
  assert.equal(loaded.password, '');
  assert.match(loaded.credentialIssue, /Enter the SMTP settings again/);
});