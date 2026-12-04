'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { PROJECTS, check, privateDirectory } = require('./staging-copy.cjs');
const MAGIC = Buffer.from('BLVRBK01');
const allowed = /^(database\.dump|encryption-keys\.json|object-[0-9]+\.bin)$/;
function regular(file) {
  const stat = fs.lstatSync(file);
  check(
    stat.isFile() && !stat.isSymbolicLink() && (stat.mode & 0o077) === 0,
    'Backup keys and ciphertext must be private regular files.',
  );
  return stat;
}
async function fingerprint(file) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}
function createVault(keyFile) {
  check(
    typeof keyFile === 'string' && keyFile.length > 0,
    'Configure a separate private backup encryption key file.',
  );
  keyFile = path.resolve(keyFile);
  check(regular(keyFile).size <= 128, 'Invalid backup encryption key file.');
  const text = fs.readFileSync(keyFile, 'utf8').trim();
  check(
    /^[a-f0-9]{64}$/i.test(text),
    'Backup encryption key must contain exactly 32 bytes as hexadecimal.',
  );
  const key = Buffer.from(text, 'hex'),
    workspaces = new Set();
  function workspace() {
    const directory = privateDirectory(
      fs.mkdtempSync(path.join(os.tmpdir(), 'belivrhq-copy-plain-')),
    );
    workspaces.add(directory);
    return directory;
  }
  function release(directory) {
    if (workspaces.delete(directory)) fs.rmSync(directory, { recursive: true, force: true });
  }
  async function encrypt(input, destination) {
    const iv = crypto.randomBytes(12),
      cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    fs.writeFileSync(destination, Buffer.concat([MAGIC, iv]), { flag: 'wx', mode: 0o600 });
    await pipeline(input, cipher, fs.createWriteStream(destination, { flags: 'a', mode: 0o600 }));
    fs.appendFileSync(destination, cipher.getAuthTag());
  }
  function decryptStream(file) {
    const size = regular(file).size;
    check(size >= 36, 'Incomplete encrypted backup.');
    const fd = fs.openSync(file, 'r'),
      header = Buffer.alloc(20),
      tag = Buffer.alloc(16);
    try {
      fs.readSync(fd, header, 0, 20, 0);
      fs.readSync(fd, tag, 0, 16, size - 16);
    } finally {
      fs.closeSync(fd);
    }
    check(header.subarray(0, 8).equals(MAGIC), 'Unrecognized encrypted backup format.');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, header.subarray(8));
    decipher.setAuthTag(tag);
    const input =
      size === 36 ? Readable.from([]) : fs.createReadStream(file, { start: 20, end: size - 17 });
    return { input, decipher };
  }
  async function open(directory) {
    directory = privateDirectory(directory);
    const root = workspace();
    try {
      const metadata = path.join(directory, 'manifest.enc');
      check(
        regular(metadata).size <= 32 * 1024 * 1024,
        'Encrypted manifest exceeds the supported bound.',
      );
      const { input, decipher } = decryptStream(metadata),
        chunks = [];
      await pipeline(input, decipher, async (stream) => {
        for await (const chunk of stream) chunks.push(chunk);
      });
      const manifest = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      check(
        manifest.version === 2 &&
          PROJECTS[manifest.role] === manifest.project &&
          Array.isArray(manifest.files),
        'Unrecognized encrypted snapshot provenance.',
      );
      const names = ['database.dump', 'encryption-keys.json', ...manifest.files.map((f) => f.file)];
      check(
        new Set(names).size === names.length && names.every((n) => allowed.test(n)),
        'Unsafe encrypted snapshot paths.',
      );
      const encryptedHashes = { 'manifest.enc': await fingerprint(metadata) };
      for (const name of names) {
        const file = path.join(directory, name + '.enc');
        const { input, decipher } = decryptStream(file);
        await pipeline(
          input,
          decipher,
          fs.createWriteStream(path.join(root, name), { flags: 'wx', mode: 0o600 }),
        );
        encryptedHashes[name + '.enc'] = await fingerprint(file);
      }
      return { directory: root, encryptedDirectory: directory, manifest, encryptedHashes };
    } catch {
      release(root);
      throw new (require('./staging-copy.cjs').CopyError)(
        'Encrypted backup could not be authenticated or opened; private details suppressed.',
      );
    }
  }
  async function seal(bundle, durableRoot) {
    durableRoot = privateDirectory(durableRoot);
    const relative = path.relative(durableRoot, keyFile);
    check(
      relative.startsWith('..' + path.sep) || path.isAbsolute(relative),
      'Keep the backup key outside the backup directory.',
    );
    const directory = privateDirectory(
      path.join(durableRoot, bundle.manifest.role + '-' + crypto.randomUUID()),
    );
    try {
      for (const name of [
        'database.dump',
        'encryption-keys.json',
        ...bundle.manifest.files.map((f) => f.file),
      ]) {
        check(allowed.test(name), 'Unsafe snapshot path.');
        regular(path.join(bundle.directory, name));
        await encrypt(
          fs.createReadStream(path.join(bundle.directory, name)),
          path.join(directory, name + '.enc'),
        );
      }
      await encrypt(
        Readable.from([JSON.stringify(bundle.manifest)]),
        path.join(directory, 'manifest.enc'),
      );
      // Authenticate and reopen the durable files; do not rely on the original plaintext.
      return await open(directory);
    } catch (error) {
      fs.rmSync(directory, { recursive: true, force: true });
      throw error;
    } finally {
      release(bundle.directory);
    }
  }
  async function verify(bundle) {
    check(
      bundle.encryptedDirectory && bundle.encryptedHashes,
      'An authenticated encrypted recovery bundle is required.',
    );
    for (const [name, hash] of Object.entries(bundle.encryptedHashes)) {
      check(
        name === 'manifest.enc' || (name.endsWith('.enc') && allowed.test(name.slice(0, -4))),
        'Unsafe encrypted snapshot path.',
      );
      const file = path.join(bundle.encryptedDirectory, name);
      regular(file);
      check((await fingerprint(file)) === hash, 'Encrypted backup changed after authentication.');
    }
  }
  return {
    workspace,
    release,
    seal,
    open,
    verify,
    cleanup() {
      for (const directory of [...workspaces]) release(directory);
    },
  };
}
module.exports = { createVault };
