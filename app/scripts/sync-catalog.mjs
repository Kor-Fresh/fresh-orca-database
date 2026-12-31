import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatalog, validateCatalog } from './catalog.mjs';

const api = 'https://api.github.com/repos/Kor-Fresh/fresh-orca-database/';
const read = async path => {
  // 읽기 작업이 제공한 전용 토큰만 사용하고 외부 리디렉션은 따르지 않는다.
  const url = new URL(path, api);
  assert(url.href === api + path && url.origin === 'https://api.github.com');
  const token = process.env.CATALOG_READ_TOKEN;
  if (process.env.GITHUB_ACTIONS === 'true') assert(token);
  const headers = token ? { Authorization: 'Bearer ' + token } : {};
  const response = await fetch(url, { headers, redirect: 'error', signal: AbortSignal.timeout(20000) });
  if (response.status !== 200) {
    console.error('GitHub API 조회 실패', path.split('/')[0], response.status);
    throw new Error();
  }
  return response.json();
};
function jsonFile(file) {
  assert(file.type === 'file' && file.encoding === 'base64' && /^[0-9a-f]{40}$/.test(file.sha));
  return JSON.parse(Buffer.from(file.content, 'base64').toString('utf8'));
}

// 기본 브랜치에서 심사한 공식 release-entry와 첨부물 지문만 사용한다.
// 태그와 릴리스에서 받은 파일은 실행하지 않는다. 원격 쓰기는 이 모듈에서 하지 않는다.
export async function planCatalog(approved, get = read) {
  const { entry, zipSha256, sumsSha256 } = approved;
  const { version, commit } = entry;
  createCatalog(entry);
  const tag = 'v' + version;
  const release = await get('releases/latest');
  assert(release.tag_name === tag && release.draft === false && release.prerelease === false &&
    Boolean(Date.parse(release.published_at)) && release.assets.length === 2);
  const zip = 'fresh-orca-database-' + version + '.zip';
  assert(['\n', '\r\n'].some(end =>
    createHash('sha256').update(zipSha256 + '  ' + zip + end).digest('hex') === sumsSha256));
  for (const [name, sha] of [[zip, zipSha256], ['SHA256SUMS', sumsSha256]]) {
    const asset = release.assets.find(item => item.name === name);
    assert(/^[a-f0-9]{64}$/.test(sha) && asset?.state === 'uploaded' && asset.digest === 'sha256:' + sha);
  }
  for (const ref of ['tags/' + tag, 'heads/runtime']) {
    const pointer = await get('git/ref/' + ref);
    assert(pointer.ref === 'refs/' + ref && pointer.object.type === 'commit' && pointer.object.sha === commit);
  }
  const manifest = jsonFile(await get('contents/orca-plugin.json?ref=' + commit));
  assert(manifest.id === 'fresh-orca-database' && manifest.version === version && manifest.name === entry.name &&
    manifest.execution === entry.execution && manifest.engines.orca === '>=' + entry.minimumOrca);
  assert.deepEqual(manifest.capabilities, [{ kind: 'storage:own' }, { kind: 'secrets:own' }]);
  const pointer = await get('git/ref/heads/catalog');
  assert(pointer.ref === 'refs/heads/catalog' && pointer.object.type === 'commit' &&
    /^[0-9a-f]{40}$/.test(pointer.object.sha));
  const parent = pointer.object.sha;
  const file = await get('contents/orca-catalog.json?ref=' + parent);
  const current = jsonFile(file);
  const [latest] = validateCatalog(current);
  if (latest.version === version) {
    assert.deepEqual(latest, entry);
    return null;
  }
  // 내림차순 검증으로 역순 반영을 막고 원본 파일의 SHA를 조건부 쓰기에 전달한다.
  const next = createCatalog(entry, current);
  const author = { name: 'Kor-Fresh', email: '56620990+Kor-Fresh@users.noreply.github.com' };
  return { branch: 'catalog', parent, sha: file.sha, message: 'feat:: Database ' + tag + ' 카탈로그 반영',
    content: Buffer.from(JSON.stringify(next, null, 2) + '\n').toString('base64'), author, committer: author };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const approved = JSON.parse(readFileSync(new URL('./catalog-release.json', import.meta.url), 'utf8'));
    const plan = await planCatalog(approved);
    if (plan) process.stdout.write(JSON.stringify(plan));
  } catch {
    console.error('정식판, 승인 지문 또는 카탈로그 검증 실패');
    process.exitCode = 1;
  }
}
