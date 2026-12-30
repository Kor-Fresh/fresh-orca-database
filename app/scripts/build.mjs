import { existsSync, mkdtempSync, renameSync, rmSync, readFileSync, readdirSync, mkdirSync, writeFileSync, copyFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { stripTypeScriptTypes } from 'node:module';
import { packageRelease } from './release.mjs';

const root = resolve(import.meta.dirname, '..');
process.chdir(root);
const manifest = JSON.parse(readFileSync('orca-plugin.json', 'utf8'));
if (manifest.manifestVersion !== 2 || manifest.execution !== 'trusted-worker' || manifest.main !== 'src/worker.ts' || 'publisher' in manifest) throw Error('플러그인 manifest 규약이 올바르지 않습니다.');
const panel = manifest.contributes.panels[0];
if (panel.title !== 'Database' || panel.icon !== 'database' || panel.entry !== 'src/views/panel.ts' || panel.ui !== 'html') throw Error('Database 패널 등록이 올바르지 않습니다.');
const required = ['storage:own', 'secrets:own'];
if (!Array.isArray(manifest.capabilities) || manifest.capabilities.length !== required.length ||
    !required.every(kind => manifest.capabilities.some(entry => entry?.kind === kind && Object.keys(entry).length === 1))) {
  throw Error('storage:own과 secrets:own 권한만 각각 하나씩 선언해야 합니다.');
}
const release = process.argv.includes('--release');
const files = ['orca-plugin.json', 'package.json', 'package-lock.json', 'tsconfig.json', 'README.md'];
function collect(folder) {
  for (const item of readdirSync(folder, { withFileTypes: true })) {
    if (item.name === 'legacy' || item.name.startsWith('.')) continue;
    if (item.isSymbolicLink()) throw Error('패키지에 링크를 포함할 수 없습니다.');
    const path = join(folder, item.name);
    if (item.isDirectory()) collect(path); else files.push(path);
  }
}
for (const folder of release ? ['src'] : ['src', 'tests', 'docs', 'scripts']) collect(folder);
// 배포 사본의 버전 선언만 바꾸고 같은 내용으로 문법을 검사한다.
function versionedPanel(source, version) {
  const semver = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
  if (typeof version !== 'string' || !semver.test(version)) throw Error('플러그인 버전 형식이 잘못되었습니다.');
  const declarations = [...source.matchAll(/^\s*const pluginVersion\s*=\s*'([^']*)'/gm)];
  const current = declarations[0]?.[1];
  if (declarations.length !== 1 || (current !== '__ORCA_PLUGIN_VERSION__' && !semver.test(current))) throw Error('패널 버전 선언은 한 곳에 있어야 합니다.');
  return source.replace(declarations[0][0], declarations[0][0].replace(current, version));
}
const entry = join(panel.entry);
const panelSource = versionedPanel(readFileSync(entry, 'utf8'), manifest.version);
for (const file of files.filter(file => file.endsWith('.ts'))) {
  const output = stripTypeScriptTypes(file === entry ? panelSource : readFileSync(file, 'utf8'), { mode: 'strip' });
  const target = resolve('output/build', file.replace(/\.ts$/, '.mjs'));
  mkdirSync(resolve(target, '..'), { recursive: true }); writeFileSync(target, output);
  const check = spawnSync(process.execPath, ['--check', target], { encoding: 'utf8' });
  if (check.status !== 0) throw Error(check.stderr || check.error?.message || '문법 검사 실패');
}
if (release) {
  packageRelease({ manifest, files, entry, panelSource, run });
  process.exit(0);
}
const stage = mkdtempSync(resolve('output/package-'));
const destination = join(stage, 'fresh-orca-database');
mkdirSync(destination, { recursive: true });
for (const file of files) {
  const target = join(destination, file);
  mkdirSync(resolve(target, '..'), { recursive: true });
  if (file === entry) writeFileSync(target, panelSource);
  else copyFileSync(file, target);
}
function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, stdio: 'inherit', windowsHide: true });
  if (result.status !== 0) throw result.error ?? Error(command + ' 실행 실패');
}

// 개발 폴더와 분리하여 잠금 파일의 런타임 의존성만 설치한다.
const npm = process.env.npm_execpath ?? resolve(process.execPath, '../node_modules/npm/bin/npm-cli.js');
run(process.execPath, [npm, 'ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', '--prefer-offline'], destination);
run(process.execPath, ['--experimental-strip-types', 'scripts/check-drivers.mjs'], destination);
const archive = 'fresh-orca-database-' + manifest.version + '.zip';
run('tar', ['-a', '-cf', archive, 'fresh-orca-database'], stage);

// 두 산출물이 준비된 뒤 기존 배포본을 교체한다.
for (const name of ['fresh-orca-database', archive]) {
  const target = resolve('output', name);
  if (existsSync(target)) renameSync(target, join(stage, 'previous-' + name));
  renameSync(join(stage, name), target);
}
rmSync(stage, { recursive: true });
console.log('플러그인 빌드 완료', resolve('output', archive));
