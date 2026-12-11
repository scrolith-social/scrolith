import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { glob } from 'glob';

describe('glob absolute ignore rules with brace-containing roots', () => {
  let root: string;

  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
  });

  it('continues to exclude a file under a root path containing brace syntax', async () => {
    root = await mkdtemp(join(tmpdir(), 'scrolith-glob-ignore-{7,8}-'));
    await writeFile(join(root, 'keep.txt'), 'synthetic keep fixture');
    await writeFile(join(root, 'excluded.log'), 'synthetic excluded fixture');

    const matches = await glob('*', {
      cwd: root,
      root,
      ignore: ['/excluded.log']
    });

    expect(matches).toContain('keep.txt');
    expect(matches).not.toContain('excluded.log');
  });
});
