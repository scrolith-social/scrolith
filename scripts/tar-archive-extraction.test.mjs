import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(import.meta.url);
const tar = require('tar');

test('pinned tar creates and extracts a gzip archive into an isolated destination', async () => {
  const root = await mkdtemp(join(tmpdir(), 'scrolith-tar-compat-'));
  const source = join(root, 'source');
  const destination = join(root, 'destination');
  const archive = join(root, 'synthetic.tar.gz');
  const relativeFile = join('nested', 'payload.txt');
  const content = 'synthetic native-build archive extraction compatibility fixture\n';

  try {
    await mkdir(join(source, 'nested'), { recursive: true });
    await mkdir(destination, { recursive: true });
    await writeFile(join(source, relativeFile), content, { flag: 'wx' });

    await tar.c({ cwd: source, file: archive, gzip: true, portable: true }, [relativeFile]);
    await tar.x({ cwd: destination, file: archive, strict: true });

    assert.equal(await readFile(join(destination, relativeFile), 'utf8'), content);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
