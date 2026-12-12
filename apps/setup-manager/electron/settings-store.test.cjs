const test = require('node:test');
const assert = require('node:assert/strict');
const { createSettingsStore } = require('./settings-store.cjs');

const file = 'user-settings.json';
const backup = file + '.bak';

function fixture(initial = {}, failTarget) {
  const files = new Map(Object.entries(initial));
  const writes = [];
  const fs = {
    readFileSync(path) {
      if (!files.has(path)) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      return files.get(path);
    },
    writeFileSync(path, data, options) {
      assert.equal(options.flush, true);
      assert.equal(options.mode, 0o600);
      files.set(path, data);
      writes.push(path);
    },
    renameSync(source, target) {
      if (target === failTarget) throw new Error('storage failure');
      files.set(target, files.get(source));
      files.delete(source);
    },
  };
  return { ...createSettingsStore(file, fs, { warn() {} }), files, writes };
}

test('first run, no-op update and atomic replacement keep the previous settings', () => {
  const f = fixture();
  const setRoot = data => { data.folder = 'A'; };
  f.updateSettings(setRoot);
  f.updateSettings(setRoot);
  assert.deepEqual(f.writes, [file + '.tmp']);
  f.updateSettings(data => { data.overlay = 'B'; });
  assert.deepEqual(f.readSettings(), { folder: 'A', overlay: 'B' });
  assert.deepEqual(JSON.parse(f.files.get(backup)), { folder: 'A' });
});

test('a recovery write retains the known-good backup and unrelated fields', () => {
  const good = '{"folder":"A"}';
  for (const damaged of [undefined, '[', 'null', '[]']) {
    const f = fixture({ [backup]: good, ...(damaged && { [file]: damaged }) });
    assert.deepEqual(f.readSettings(), { folder: 'A' });
    f.updateSettings(data => { data.count = 1; });
    assert.deepEqual(f.readSettings(), { folder: 'A', count: 1 });
    assert.equal(f.files.get(backup), good);
  }
});

test('unreadable settings never become writable startup defaults', () => {
  for (const damaged of [{ [file]: 'null' }, { [file]: 'bad', [backup]: 'bad' }, { [backup]: '[]' }]) {
    const f = fixture(damaged);
    assert.deepEqual(f.readSettings(), {});
    assert.throws(() => f.updateSettings(data => { data.count = 1; }), /user-settings/);
    assert.deepEqual(Object.fromEntries(f.files), damaged);
    assert.deepEqual(f.writes, []);
  }
});

test('rename failures leave a working copy of the original settings', () => {
  for (const target of [file, backup]) {
    const f = fixture({ [file]: '{"folder":"A"}' }, target);
    assert.throws(() => f.updateSettings(data => { data.folder = 'B'; }), /storage failure/);
    assert.deepEqual(f.readSettings(), { folder: 'A' });
  }
});
