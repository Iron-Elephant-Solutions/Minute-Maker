const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');

function normalizeSettings(settings) {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw new Error('Invalid settings.');
  return {
    recipient: typeof settings.recipient === 'string' ? settings.recipient.trim() : '',
    host: typeof settings.host === 'string' ? settings.host.trim() : '',
    port: Number(settings.port) || 587,
    security: ['tls', 'ssl', 'none'].includes(settings.security) ? settings.security : 'tls',
    username: typeof settings.username === 'string' ? settings.username : '',
    password: typeof settings.password === 'string' ? settings.password : '',
    formats: Array.isArray(settings.formats) ? settings.formats.filter((format) => ['docx', 'pdf', 'txt'].includes(format)) : ['docx', 'txt'],
  };
}

function createSettingsStore(filePath, safeStorage, platform = process.platform) {
  async function requireSecureStorage() {
    let available = await safeStorage.isAsyncEncryptionAvailable();
    if (available && platform === 'linux') {
      const probe = await safeStorage.encryptStringAsync('minute-maker-storage-check');
      available = ['v11', 'v12'].includes(probe.subarray(0, 3).toString('ascii'));
    }
    if (!available) {
      throw new Error('Secure system storage is unavailable. Unlock your system keychain or credential store before using SMTP settings.');
    }
  }

  async function save(settings) {
    const normalized = normalizeSettings(settings);
    await requireSecureStorage();
    let encrypted;
    try {
      const ciphertext = await safeStorage.encryptStringAsync(JSON.stringify(normalized));
      if (platform === 'linux' && !['v11', 'v12'].includes(ciphertext.subarray(0, 3).toString('ascii'))) {
        throw new Error('Secure system storage is unavailable.');
      }
      encrypted = ciphertext.toString('base64');
    } catch {
      throw new Error('Could not encrypt SMTP settings. Check your system credential store.');
    }
    const temporaryPath = `${filePath}.${randomUUID()}.tmp`;
    try {
      await fs.writeFile(temporaryPath, JSON.stringify({ version: 1, encrypted }), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      await fs.rename(temporaryPath, filePath);
    } finally {
      await fs.rm(temporaryPath, { force: true });
    }
    return normalized;
  }

  async function load() {
    let contents;
    try {
      contents = await fs.readFile(filePath, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return normalizeSettings({});
      throw new Error('Could not read SMTP settings. Check the settings file permissions.');
    }
    let stored;
    try {
      stored = JSON.parse(contents);
      if (!stored || typeof stored !== 'object' || Array.isArray(stored)) throw new Error();
    } catch {
      throw new Error('The SMTP settings file is invalid. It has not been overwritten.');
    }
    if (!Object.hasOwn(stored, 'version') && !Object.hasOwn(stored, 'encrypted')) return save(stored);
    if (stored.version !== 1 || typeof stored.encrypted !== 'string' || !stored.encrypted) {
      throw new Error('The encrypted SMTP settings format is invalid or unsupported.');
    }
    await requireSecureStorage();
    let decrypted;
    try {
      decrypted = await safeStorage.decryptStringAsync(Buffer.from(stored.encrypted, 'base64'));
      decrypted.settings = normalizeSettings(JSON.parse(decrypted.result));
    } catch {
      throw new Error('Could not decrypt SMTP settings. Use the original OS account and unlock its credential store.');
    }
    if (decrypted.shouldReEncrypt) await save(decrypted.settings);
    return decrypted.settings;
  }

  return { load, save };
}

function createSettingsManager(filePath, preferencesPath, safeStorage, platform = process.platform) {
  const secureStore = createSettingsStore(filePath, safeStorage, platform);
  let sessionSettings;
  let sessionIssue = '';

  async function loadPreferences() {
    try {
      const settings = JSON.parse(await fs.readFile(preferencesPath, 'utf8'));
      return { formats: normalizeSettings({ formats: settings.formats }).formats, credentialPending: settings.credentialPending === true };
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw new Error('Could not read settings preferences. They have not been overwritten.');
    }
  }

  async function savePreferences(settings, credentialPending) {
    const temporaryPath = `${preferencesPath}.${randomUUID()}.tmp`;
    try {
      await fs.writeFile(temporaryPath, JSON.stringify({ formats: settings.formats, credentialPending }), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      await fs.rename(temporaryPath, preferencesPath);
    } finally {
      await fs.rm(temporaryPath, { force: true });
    }
  }

  async function load() {
    if (sessionSettings) return { ...sessionSettings, credentialIssue: sessionIssue, sessionOnly: true };
    const savedPreferences = await loadPreferences();
    const formats = savedPreferences?.formats;
    if (savedPreferences?.credentialPending) {
      return { ...normalizeSettings({ formats }), credentialIssue: 'Enter the SMTP settings again. They were not saved securely.', sessionOnly: false };
    }
    if (savedPreferences) {
      try {
        await fs.access(filePath);
      } catch (error) {
        if (error.code === 'ENOENT') return { ...normalizeSettings({ formats }), credentialIssue: '', sessionOnly: false };
        throw error;
      }
    }
    try {
      const stored = await secureStore.load();
      return { ...stored, formats: formats || stored.formats, credentialIssue: '', sessionOnly: false };
    } catch (error) {
      return { ...normalizeSettings({ formats }), credentialIssue: error.message, sessionOnly: false };
    }
  }

  async function save(settings, options = {}) {
    const normalized = normalizeSettings(settings);
    await loadPreferences();
    let hasStoredCredentials = true;
    try {
      await fs.access(filePath);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      hasStoredCredentials = false;
    }
    if (!hasStoredCredentials && !normalized.password && !normalized.host && !normalized.recipient && !normalized.username) {
      await savePreferences(normalized, false);
      sessionSettings = undefined;
      sessionIssue = '';
      return { sessionOnly: false, credentialIssue: '' };
    }
    let existingError;
    try {
      await secureStore.load();
    } catch (error) {
      existingError = error;
    }
    await savePreferences(normalized, true);
    if (existingError && !options.replaceCredentials) {
      sessionSettings = normalized;
      sessionIssue = `${existingError.message} SMTP settings are available only for this session; saved credentials were not replaced.`;
      return { sessionOnly: true, credentialIssue: sessionIssue };
    }
    try {
      await secureStore.save(normalized);
      await savePreferences(normalized, false);
      sessionSettings = undefined;
      sessionIssue = '';
      return { sessionOnly: false, credentialIssue: '' };
    } catch (error) {
      sessionSettings = normalized;
      sessionIssue = `${error.message} SMTP settings are available only for this session.`;
      return { sessionOnly: true, credentialIssue: sessionIssue };
    }
  }

  return { load, save };
}

module.exports = { createSettingsStore, createSettingsManager };