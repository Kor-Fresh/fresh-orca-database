import { execFileSync } from 'node:child_process';
import { strict as assert } from 'node:assert';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// 배포 커밋의 루트가 설치 경로이므로 source.path를 생략한다.
const source = { kind: 'git', url: 'https://github.com/Kor-Fresh/fresh-orca-database.git', ref: 'runtime' };
const id = 'kor-fresh.fresh-orca-database';
const read = path => JSON.parse(readFileSync(path, 'utf8'));
function stable(version) {
  assert.equal(typeof version, 'string');
  assert.match(version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/, '안정판만 허용합니다.');
  return version.split('.').map(BigInt);
}

export function validateCatalog(catalog) {
  assert.equal(catalog.catalogVersion, 2);
  assert.equal(catalog.owner, 'Kor-Fresh');
  assert.equal(catalog.plugins.length, 1);
  const plugin = catalog.plugins[0];
  assert.equal(plugin.id, id);
  assert.deepEqual(plugin.source, source);
  assert(plugin.releases.length > 0 && plugin.releases.length <= 32);
  let last;
  for (const entry of plugin.releases) {
    const current = stable(entry.version);
    if (last) {
      const index = current.findIndex((part, i) => part !== last[i]);
      assert(index >= 0 && last[index] > current[index], '중복 없이 최신순으로 정렬해야 합니다.');
    }
    assert.match(entry.commit, /^[a-f0-9]{40}$/);
    assert.match(entry.contentHash, /^[a-f0-9]{64}$/);
    assert.equal(entry.execution, 'trusted-worker');
    assert.deepEqual([...entry.capabilities].sort(), ['secrets:own', 'storage:own']);
    stable(entry.minimumOrca);
    last = current;
  }
  return plugin.releases;
}

export function createCatalog(entry, previous) {
  stable(entry.version);
  const releases = previous ? validateCatalog(previous) : [];
  const catalog = { catalogVersion: 2, name: 'Fresh Database', owner: 'Kor-Fresh',
    plugins: [{ id, source, releases: [entry, ...releases] }] };
  validateCatalog(catalog);
  return catalog;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , runtime, destination, previous] = process.argv;
  const run = (cmd, args) => execFileSync(cmd, args, { cwd: runtime, encoding: 'utf8', windowsHide: true }).trim();
  const orca = process.platform === 'win32' ? 'orca.exe' : 'orca';
  assert.equal(run('git', ['status', '--porcelain', '--untracked-files=all']), '');
  const { result } = JSON.parse(run(orca, ['plugin', 'release-entry', '.', '--json']));
  assert(!result.note && !result.sourcePath && result.entry, '깨끗한 배포 루트의 커밋이 필요합니다.');
  assert.equal(result.entry.commit, run('git', ['rev-parse', 'HEAD']));
  assert.equal(read(resolve(runtime, 'orca-plugin.json')).id, 'fresh-orca-database');
  const catalog = createCatalog(result.entry, previous && read(previous));
  const path = resolve(destination, 'orca-catalog.json');
  writeFileSync(path, JSON.stringify(catalog, null, 2) + '\n', { flag: 'wx' });
  validateCatalog(read(path));
  assert(JSON.parse(run(orca, ['plugin', 'validate', path, '--json'])).ok);
}
