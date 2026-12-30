import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

const json = path => JSON.parse(readFileSync(path, 'utf8'));
const digest = file => createHash('sha256').update(readFileSync(file)).digest('hex');

// 설치 원본 output/fresh-orca-database와 공개 후보를 분리한다.
export function packageRelease({ manifest, files, entry, panelSource, run }) {
  const { id, version } = manifest;
  const lock = json('package-lock.json');
  if (id !== 'fresh-orca-database' || !/^\d+\.\d+\.\d+$/.test(version) ||
      manifest.contributes.panels.length !== 1 || manifest.contributes.panels[0].whenHidden !== 'keep' ||
      json('package.json').version !== version || lock.version !== version || lock.lockfileVersion !== 3) {
    throw Error('안정판 버전, 패널 및 잠금 파일을 확인하세요.');
  }
  for (const [name, pkg] of Object.entries(lock.packages)) {
    if (name && (!pkg.resolved?.startsWith('https://registry.npmjs.org/') ||
        !/^sha512-[A-Za-z0-9+/]{86}==$/.test(pkg.integrity) || pkg.link)) throw Error('잠금 파일 출처 또는 무결성 오류');
  }
  const output = resolve('output/public', 'v' + version);
  if (existsSync(output)) throw Error('동일 버전 후보가 있습니다. 새 격리 작업 폴더를 사용하세요.');
  mkdirSync(dirname(output), { recursive: true });
  const stage = mkdtempSync(resolve('output/public/stage-'));
  const tree = join(stage, id);
  const copy = (from, to) => { mkdirSync(dirname(to), { recursive: true }); copyFileSync(from, to); };
  try {
    for (const file of ['package.json', 'package-lock.json']) copy(file, join(stage, file));
    const npm = process.env.npm_execpath ?? resolve(process.execPath, '../node_modules/npm/bin/npm-cli.js');
    run(process.execPath, [npm, 'ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], stage);
    copy('orca-plugin.json', join(tree, 'orca-plugin.json'));
    writeFileSync(join(tree, 'package.json'), JSON.stringify({ name: id, version, private: true, type: 'module' }) + '\n');
    for (const file of files.filter(f => f.startsWith(join('src', '/')))) {
      if (!file.endsWith('.ts')) throw Error('공개 소스 확장자를 확인하세요.');
      const dest = join(tree, file);
      if (file === entry) { mkdirSync(dirname(dest), { recursive: true }); writeFileSync(dest, panelSource); }
      else copy(file, dest);
    }
    const modules = join(stage, 'node_modules');
    for (const item of readdirSync(modules, { recursive: true, withFileTypes: true })) {
      if (item.isSymbolicLink()) throw Error('의존성 링크는 배포하지 않습니다.');
      if (!item.isFile()) continue;
      const path = join(item.parentPath, item.name).slice(modules.length + 1).replaceAll('\\', '/');
      if (/(^|\/)(tests?|testing|spec|bench|benchmarks?|examples?)(\/|\.)|\.test\.|(^|\/)\./i.test(path)) continue;
      if (!/\.(?:[cm]?js|json)$/i.test(path) && !/^(?:licen[cs]e|notice|copying|authors)(\..*)?$/i.test(basename(path)) &&
          !/^(pg-types|pgpass)\/README.md$/i.test(path)) continue;
      copy(join(modules, path), join(tree, 'node_modules', path));
    }
    for (const pkg of ['pg-types', 'pgpass']) {
      const notice = readFileSync(join(tree, 'node_modules', pkg, 'README.md'), 'utf8');
      if (!/copyright/i.test(notice) || !/permission is hereby granted/i.test(notice)) throw Error('제3자 고지가 누락되었습니다.');
    }
    const checker = join(tree, 'scripts/check-drivers.mjs');
    copy('scripts/check-drivers.mjs', checker);
    run(process.execPath, ['--experimental-strip-types', checker], tree);
    rmSync(dirname(checker), { recursive: true });
    const archive = id + '-' + version + '.zip';
    run('tar', ['-a', '-cf', archive, id], stage);
    writeFileSync(join(stage, 'SHA256SUMS'), digest(join(stage, archive)) + '  ' + archive + '\n');
    for (const file of ['node_modules', 'package.json', 'package-lock.json']) rmSync(join(stage, file), { recursive: true });
    renameSync(stage, output);
    console.log('공개 후보 준비 완료', output);
  } finally {
    if (existsSync(stage)) rmSync(stage, { recursive: true });
  }
}
