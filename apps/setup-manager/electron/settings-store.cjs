// Startup can continue with defaults if both files are unreadable. Mutations
// always require a fresh, valid source (or a genuine first run).
function createSettingsStore(file, fs, logger = console) {
  const backup = file + '.bak';

  function load(path) {
    const data = JSON.parse(fs.readFileSync(path, 'utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new Error('Expected a settings object');
    }
    return data;
  }

  function current() {
    try {
      return { data: load(file), primary: true };
    } catch (error) {
      try {
        return { data: load(backup), primary: false };
      } catch (backupError) {
        if (error.code === 'ENOENT' && backupError.code === 'ENOENT') {
          return { data: {}, primary: false };
        }
        throw new Error('user-settings.json과 백업을 읽지 못했습니다. 파일 내용과 접근 권한을 확인하세요.', { cause: error });
      }
    }
  }

  function readSettings() {
    try {
      return current().data;
    } catch (error) {
      logger.warn('[settings]', error.message);
      return {};
    }
  }

  function replace(path, json) {
    const tmp = path + '.tmp';
    fs.writeFileSync(tmp, json, { encoding: 'utf8', mode: 0o600, flush: true });
    fs.renameSync(tmp, path);
  }

  function updateSettings(change) {
    const { data, primary } = current();
    const previous = JSON.stringify(data, null, 2);
    change(data);
    const next = JSON.stringify(data, null, 2);
    if (primary) {
      if (previous === next) return;
      // Never copy a corrupted primary over the backup used for recovery.
      replace(backup, previous);
    }
    replace(file, next);
  }

  return { readSettings, updateSettings };
}

module.exports = { createSettingsStore };
