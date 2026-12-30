import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

test('드라이버 검사는 상위 모듈과 불완전한 promise API를 거부한다', t => {
  const parent = mkdtempSync(join(tmpdir(), 'orca-driver-'));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const plugin = join(parent, 'plugin');
  for (const file of ['src/utils', 'src/protocol.ts', 'package.json', 'scripts/check-drivers.mjs']) {
    cpSync(resolve(import.meta.dirname, '..', file), join(plugin, file), { recursive: true });
  }
  const check = () => spawnSync(process.execPath, [join(plugin, 'scripts/check-drivers.mjs')], {
    cwd: parent, encoding: 'utf8', windowsHide: true
  });
  const modules = join(parent, 'node_modules');
  mkdirSync(modules);
  writeFileSync(join(modules, 'pg.js'), 'exports.Client = exports.Query = class {};');
  const outside = check();
  assert.equal(outside.status, 1);
  assert.match(outside.stderr, /배포 폴더 외부 모듈/);

  const local = join(plugin, 'node_modules');
  cpSync(modules, local, { recursive: true });
  mkdirSync(join(local, 'mysql2'));
  writeFileSync(join(local, 'mysql2/index.js'), 'exports.createConnection = () => {};');
  const promise = join(local, 'mysql2/promise.js');
  writeFileSync(promise, '');
  const incomplete = check();
  assert.equal(incomplete.status, 1);
  assert.match(incomplete.stderr, /mysql2\/promise\.createConnection/);
  writeFileSync(promise, 'exports.createConnection = async () => {};');
  const complete = check();
  assert.equal(complete.status, 0, complete.stderr);
  assert.deepEqual(Object.keys(JSON.parse(complete.stdout)), ['pg', 'mysql2', 'mysql2/promise']);
});
