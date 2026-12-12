// Verify the exact files staged for a Windows update. No installation or network.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { gunzipSync } = require('node:zlib');
const { load } = require('js-yaml');
const { version } = require('../package.json');

const repo = path.resolve(__dirname, '../../..');
const output = path.resolve(process.argv[2] || path.resolve(__dirname, '../release'));
const sender = 'frc-pitwall-sender.exe';
const installer = 'Minmo-Driver-Pack-Setup.exe';
const resources = path.join(output, 'win-unpacked', 'resources');

async function digest(file) {
  const hash = createHash('sha512');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('base64');
}

function assets(dir) {
  return fs.readdirSync(dir, { recursive: true }).filter(f => fs.statSync(path.join(dir, f)).isFile()).sort();
}

async function verifyApp() {
  const asar = await import('@electron/asar');
  const archive = path.join(resources, 'app.asar');
  const app = path.resolve(__dirname, '..');
  const entries = asar.listPackage(archive).map(name => name.replace(/^[/\\]/, ''));
  let count = 0;
  for (const section of ['dist', 'electron']) {
    const expected = assets(path.join(app, section))
      .filter(file => !file.endsWith('.test.cjs'))
      .map(file => path.join(section, file));
    const actual = entries.filter(file => file.startsWith(section + path.sep) && !asar.statFile(archive, file).files).sort();
    assert.deepEqual(actual, expected, 'unexpected or missing files in ' + section);
    for (const file of expected) {
      const original = fs.readFileSync(path.join(app, file));
      assert.ok(asar.extractFile(archive, file).equals(original), 'stale app file: ' + file);
    }
    count += expected.length;
  }
  return count;
}

async function verify() {
  const update = load(fs.readFileSync(path.join(output, 'latest.yml'), 'utf8'));
  const binary = path.join(output, installer);
  const { size } = fs.statSync(binary);
  assert.equal(update.version, version);
  assert.equal(update.path, installer);
  const item = update.files.find(file => file.url === installer);
  assert.ok(item, 'missing installer in latest.yml');
  assert.equal(item.size, size);
  const sha512 = await digest(binary);
  assert.equal(update.sha512, sha512);
  assert.equal(item.sha512, sha512);

  const map = JSON.parse(gunzipSync(fs.readFileSync(binary + '.blockmap')));
  assert.equal(map.version, '2');
  let covered = 0;
  for (const file of map.files) {
    assert.equal(file.offset, covered);
    assert.equal(file.sizes.length, file.checksums.length);
    covered += file.sizes.reduce((sum, bytes) => sum + bytes, 0);
  }
  assert.equal(covered, size, 'block map does not cover the installer');

  const bundled = path.join(resources, 'sender');
  assert.equal(await digest(path.join(bundled, sender)), await digest(path.join(repo, 'build/artifacts', sender)));
  const strategy = path.join('data', 'strategy', 'normalized');
  const expected = assets(path.join(repo, strategy));
  assert.ok(expected.includes('manifest.json'));
  assert.deepEqual(assets(path.join(bundled, strategy)), expected);
  for (const name of expected) {
    assert.equal(await digest(path.join(bundled, strategy, name)), await digest(path.join(repo, strategy, name)), name);
  }
  const appFiles = await verifyApp();
  console.log('WINDOWS_PACKAGE_OK', { version, size, strategyFiles: expected.length, appFiles });
}

verify().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
