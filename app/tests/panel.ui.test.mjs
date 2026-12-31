// 별도 실행: playwright-core와 Chrome이 있는 환경에서 node --test tests/panel.ui.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, stripTypeScriptTypes } from 'node:module';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { credentialBindingText } from '../src/protocol.ts';

const { chromium } = createRequire(import.meta.url)('playwright-core');
let browser;
before(async () => { browser = await chromium.launch({ channel: 'chrome' }); });
after(async () => { await browser?.close(); });

const manifest = JSON.parse(await readFile(new URL('../orca-plugin.json', import.meta.url), 'utf8'));

async function panel(t, width, height, store, framed = false, version = manifest.version) {
  const page = await browser.newPage({ viewport: { width, height }, serviceWorkers: 'block' });
  const errors = [];
  t.after(async () => {
    if (!page.isClosed() && store?.rpc && await page.evaluate(() => window.accessedSecrets === true)) errors.push('직접 비밀 접근');
    await page.close();
    assert.deepEqual(errors, []);
  });
  page.on('pageerror', () => errors.push('패널 예외'));
  page.setDefaultTimeout(3000);
  // 문서와 화면 모듈만 메모리에서 응답하고 나머지 네트워크 요청은 차단한다.
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === 'https://panel.invalid') {
      if (framed && url.pathname === '/' && !url.search) return route.fulfill({
        contentType: 'text/html', body: '<!doctype html><iframe src="/?panel" style="width:1100px;height:740px"></iframe>'
      });
      if (url.pathname === '/') return route.fulfill({
        contentType: 'text/html', body: '<!doctype html><body><script type="module" src="/views/panel.ts"></script>'
      });
      if (/^\/(protocol|views\/[\w-]+|components\/[\w-]+|utils\/csv)\.ts$/.test(url.pathname)) {
        let source = await readFile(new URL('../src' + url.pathname, import.meta.url), 'utf8');
        if (url.pathname === '/views/panel.ts' && version) {
          source = source.replace('__ORCA_PLUGIN_VERSION__', version);
        }
        return route.fulfill({ contentType: 'text/javascript', body: stripTypeScriptTypes(source) });
      }
    }
    errors.push('허용하지 않은 요청');
    return route.abort();
  });
  if (store) {
    store.pages.add(page);
    page.on('close', () => store.pages.delete(page));
    await page.exposeFunction('storageCall', (op, key, value) => store.request(page, op, key, value));
    if (store.rpc) {
      await page.exposeFunction('credentialCall', (op, input) => store.rpc(op, input));
      page.on('console', message => {
        if (/PASSWORD_MARKER|KEY_MARKER|SECRET_MARKER/.test(message.text())) errors.push('비밀값 로그 노출');
      });
    }
  }
  await page.addInitScript(() => {
    const tables = [{ name: 'products', key: 'products', kind: 'table', ddl: 'CREATE TABLE products(id INTEGER)' }];
    let seq = 0;
    const listeners = new Set();
    window.calls = [];
    window.newSource = () => {
      const get = id => document.getElementById(id);
      if (!get('welcome').hidden) get('create').click();
      else {
        get('editSource').click();
        get('newProfile').click();
      }
    };
    window.orca = {
      on(event, listener) {
        if (event === 'theme') window.themeChanged = listener;
        return { dispose() { if (event === 'theme') delete window.themeChanged; } };
      },
      storage: window.storageCall ? {
        keys: () => window.storageCall('keys'),
        get: key => window.storageCall('get', key),
        set: (key, value) => window.storageCall('set', key, value),
        delete: key => window.storageCall('delete', key),
        onDidChange(listener) {
          listeners.add(listener);
          window.sourceChanged = event => listeners.forEach(notify => notify(event));
          return { dispose() { listeners.delete(listener); } };
        }
      } : undefined,
      files: { async saveAs({ data }) { window.csv = data; return { status: 'saved' }; } },
      plugin: { async request(name, input = {}) {
        const op = name.replace(/^database\./, '');
        if (window.credentialCall) return window.credentialCall(op, input);
        const { connectionId, sql, token, key } = input;
        window.calls.push({ op, connectionId, sql, token, key, path: input.path, readOnly: input.readOnly });
        switch (op) {
          case 'gitUpdate': return {enabled:false,status:input.action==='read'?'ready':'submitted'};
          case 'forgetTemporary': return null;
          case 'isCurrent': return window.originalValid === true && connectionId === 'mock-1';
          case 'testConnection':
          case 'connect':
            if (input.remote) throw Error('SQLite 이외의 연결 차단');
            if (!input.path?.trim()) throw Error('빈 SQLite 경로 요청');
            if (window.failConnect) throw window.syntheticError(input);
            if (op === 'testConnection') return { ok: true };
            return { id: 'mock-' + ++seq, label: 'SQLite ' + seq, demo: false, tables };
          case 'describe': return tables[0].ddl;
          case 'query': return { columns: ['id'], rows: [['42'], ['73']], elapsedMs: 1, readOnly: true, changed: 0, truncated: false };
          case 'prepareWrite': return { token: 'ticket-' + window.calls.length, sql, label: connectionId, expiresAt: Date.now() + 10000 };
          case 'commitWrite': return { columns: [], rows: [], elapsedMs: 1, readOnly: false, changed: 1, truncated: false };
          case 'disconnect':
          case 'cancel': return null;
          default: throw Error('예상하지 못한 요청 ' + name);
        }
      } }
    };
    if (window.credentialCall) Object.defineProperty(window.orca, 'secrets', {
      get() { window.accessedSecrets = true; throw Error('직접 비밀 접근'); }
    });
  });
  await page.addInitScript(() => {
    window.syntheticError = input => {
      const error = new Error('RAW_MARKER ' + JSON.stringify(input));
      error.stack = 'STACK_MARKER';
      return error;
    };
  });
  await page.goto('https://panel.invalid/');
  return page;
}

const editor = page => page.getByRole('textbox', { name: 'SQL 편집기' });
const calls = page => page.evaluate(() => window.calls);
const tabs = page => page.locator('#tabs').getByRole('tab');
const fixturePath = 'C:\\synthetic\\products.sqlite';

// 브리지에서만 처리하는 합성 경로로 서로 다른 파일 연결을 구분한다.
async function configureFixture(page, path = fixturePath) {
  await page.evaluate(() => window.newSource());
  await page.evaluate(path => {
    const engine = document.getElementById('engine');
    engine.value = 'sqlite';
    engine.dispatchEvent(new Event('change', { bubbles: true }));
    const field = document.getElementById('path');
    field.value = path;
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }, path);
}

async function openFixture(page, path) {
  await configureFixture(page, path);
  await activate(page, 'open');
}

async function geometry(page, selectors) {
  const result = await page.evaluate(selectors => {
    const boxes = { overflow: document.documentElement.scrollWidth - innerWidth };
    for (const selector of selectors) {
      const rect = document.querySelector(selector)?.getBoundingClientRect();
      boxes[selector] = rect && [rect.x, rect.y, rect.width, rect.height].map(Math.round);
    }
    return boxes;
  }, selectors);
  console.log(result);
  assert.equal(result.overflow, 0);
  for (const key of selectors) {
    const [x, y, w, h] = result[key] ?? [];
    assert.ok(x >= -1 && y >= -1 && y + h <= page.viewportSize().height + 1 && w > 0 && h > 0 && x + w <= page.viewportSize().width + 1, key);
  }
}

for (const [width, height] of [[390, 844], [2560, 1392]]) {
  test(width + ' 탐색기와 연결 대화상자', async t => {
    const page = await panel(t, width, height);
    const tree = page.getByRole('complementary', { name: '데이터베이스 탐색기' });
    assert.equal(await tree.count(), 1);
    await geometry(page, ['aside']);
    await activate(page, 'editSource');
    const modal = page.getByRole('dialog', { name: '데이터 소스 및 드라이버' });
    await modal.waitFor();
    await geometry(page, ['#sources', '.db-modal-nav', '#engine', '#open']);
    await activate(page, 'closeSources');
    await modal.waitFor({ state: 'hidden' });
    assert.deepEqual(await calls(page), []);
  });

  test(width + ' 테이블 자동 조회와 SQL 탭 복원', async t => {
    const page = await panel(t, width, height);
    await openFixture(page);
    assert.ok(await page.locator('#write').isDisabled());
    await editor(page).fill('SELECT 42;');
    const tab = await tabs(page).getAttribute('data-tab');
    const source = await tabs(page).getAttribute('data-source');
    assert.ok(tab && source);
    await geometry(page, ['#sql', '#run', '#tabs']);
    await page.locator(`.db-tree-row[data-key="products"][data-source="${source}"]`).press('Enter');
    await page.getByRole('table', { name: '조회 결과' }).getByText('42', { exact: true }).waitFor();
    await geometry(page, ['#grid', '#filters', '.db-table thead th']);
    await page.locator('#where').fill('id > 0');
    await page.locator('#orderBy').fill('id DESC');
    await page.locator('#orderBy').press('Enter');
    assert.match((await calls(page)).at(-1).sql, /WHERE id > 0\s+ORDER BY id DESC/);
    const query = (await calls(page)).find(c => c.op === 'query');
    assert.equal(query.connectionId, 'mock-1');
    assert.match(query.sql, /products/);
    assert.equal(await tabs(page).count(), 2);
    await page.locator(`[role="tab"][data-tab="${tab}"][data-source="${source}"]`).press('Enter');
    assert.equal(await editor(page).inputValue(), 'SELECT 42;');
    await editor(page).press('Control+Enter');
    assert.equal((await calls(page)).at(-1).sql, 'SELECT 42;');
    await geometry(page, ['#sql', '#results', '#grid']);
  });
}

test('쓰기 승인 전 실행 금지와 취소 후 새 토큰 사용', async t => {
  const page = await panel(t, 1440, 900);
  await configureFixture(page);
  await activate(page, 'readOnly');
  await page.locator('#open').click();
  const sql = 'UPDATE products SET id = 42;';
  await editor(page).fill(sql);
  const actions = ['#reject', 'Escape', '#approve'];
  for (const action of actions) {
    await page.locator('#write').check();
    await editor(page).press('Control+Enter');
    const dialog = page.getByRole('dialog');
    await dialog.waitFor();
    assert.ok((await dialog.innerText()).includes(sql));
    const before = await calls(page);
    assert.equal(before.at(-1).op, 'prepareWrite');
    assert.equal(before.at(-1).connectionId, 'mock-1');
    assert.equal(before.some(c => ['query', 'commitWrite'].includes(c.op)), false);
    if (action === 'Escape') await page.keyboard.press('Escape');
    else await page.locator(action).click();
    await dialog.waitFor({ state: 'hidden' });
    const sent = (await calls(page)).slice(before.length);
    assert.deepEqual(sent.map(c => c.op), [action === '#approve' ? 'commitWrite' : 'cancel']);
    if (action === '#approve') assert.equal(sent[0].token, 'ticket-' + before.length);
  }
});

test('연결 실패 시 조회 차단', async t => {
  const page = await panel(t, 1440, 900);
  await page.evaluate(() => { window.failConnect = true; });
  await openFixture(page);
  await assertFailure(page, 'open', sqliteAdvice);
  assert.equal(await page.locator('#run:enabled').count(), 0);
  await activate(page, 'run');
  assert.deepEqual((await calls(page)).map(c => c.op), ['connect', 'forgetTemporary']);
});

test('패널 조회 결과의 고정 열 너비 조절과 필터링된 CSV 저장', async t => {
  const page = await panel(t, 1440, 900);
  await openFixture(page);
  await editor(page).fill('SELECT id FROM products;');
  await editor(page).press('Control+Enter');
  await geometry(page, ['#sql', '#grid']);
  const table = page.locator('#grid .db-table');
  assert.equal(await table.evaluate(node => getComputedStyle(node).tableLayout), 'fixed');
  const handle = table.locator('.db-resize');
  const cell = table.getByRole('cell', { name: '42' });
  const before = (await cell.boundingBox()).width;
  const { x, y, width, height } = await handle.boundingBox();
  await page.mouse.move(x + width / 2, y + height / 2);
  await page.mouse.down();
  await page.mouse.move(x + width / 2 + 50, y + height / 2, { steps: 5 });
  await page.mouse.up();
  const after = (await cell.boundingBox()).width;
  console.log({ before, after });
  assert.ok(Math.abs(after - before - 50) <= 1);
  await page.getByRole('searchbox', { name: '현재 결과 필터' }).fill('42');
  await table.getByText('73').waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: 'CSV 저장' }).click();
  assert.equal(await page.evaluate(() => window.csv), '\uFEFF"id"\r\n"42"');
});

test('다른 소스 연결 후 이전 탭의 대상 격리', async t => {
  const page = await panel(t, 1440, 900);
  await openFixture(page);
  await editSetting(page, 'sql', 'SELECT 41;');
  const first = await tabs(page).getAttribute('data-tab');
  const source = await tabs(page).getAttribute('data-source');
  await openFixture(page, 'C:\\synthetic\\second.sqlite');
  assert.equal(await tabs(page).count(), 2);
  const second = page.locator(`#tabs [role="tab"]:not([data-source="${source}"])`);
  assert.equal(await second.count(), 1);
  await editSetting(page, 'sql', 'SELECT 42;');
  await activate(page, 'run');
  assert.equal((await calls(page)).at(-1).connectionId, 'mock-2');
  await page.locator(`#tabs [data-tab="${first}"][data-source="${source}"]`).evaluate(node => node.click());
  assert.ok(await editor(page).inputValue() === 'SELECT 41;');
  await activate(page, 'run');
  assert.equal((await calls(page)).filter(c => c.op === 'query').length, 1);
  await activate(page, 'reconnect');
  await page.waitForFunction(() => !document.getElementById('run').disabled);
  assert.ok(await page.evaluate(path => !document.getElementById('sources').open &&
    window.calls.filter(c => c.op === 'connect').at(-1).path === path, fixturePath));
  await activate(page, 'run');
  const last = (await calls(page)).at(-1);
  assert.equal(last.connectionId, 'mock-3');
  assert.equal(last.sql, 'SELECT 41;');
});

test('모달에서 연결 테스트와 연결 실패 후 이전 탭 실행 차단', async t => {
  for (const valid of [false, true]) {
    const page = await panel(t, 1440, 900);
    await openFixture(page);
    await configureFixture(page, 'C:\\synthetic\\second.sqlite');
    await page.evaluate(valid => { window.failConnect = true; window.originalValid = valid; }, valid);
    for (const action of ['testConnection', 'open']) {
      await activate(page, action);
      await assertFailure(page, action, sqliteAdvice);
    }
    await activate(page, 'closeSources');
    assert.equal(await tabs(page).count(), 1);
    const history = await calls(page);
    assert.deepEqual(history.map(c => c.op), ['connect', 'testConnection', 'connect', 'forgetTemporary', 'isCurrent']);
    assert.ok(history.at(-1).connectionId === 'mock-1');
    await activate(page, 'run');
    const queries = (await calls(page)).filter(c => c.op === 'query');
    assert.equal(queries.length, valid ? 1 : 0);
    if (valid) assert.ok(queries[0].connectionId === 'mock-1');
    else assert.ok(await page.locator('#run').isDisabled());
  }
});

// MariaDB 검사는 헤드리스 문서 안에서만 DOM 이벤트를 발생시킨다.
async function mariaPanel(t, database = '') {
  const page = await panel(t, 1200, 800);
  await page.evaluate(database => {
    const byId = id => document.getElementById(id);
    const set = (id, value) => {
      const field = byId(id);
      field.value = value;
      field.dispatchEvent(new Event('input', { bubbles: true }));
      field.dispatchEvent(new Event('change', { bubbles: true }));
    };
    const enterPassword = () => set('password', 'synthetic-only');
    const setup = (name, db) => {
      window.newSource();
      set('sourceName', name);
      set('engine', 'mariadb');
      set('host', 'unit.invalid');
      set('user', 'fixture');
      enterPassword();
      set('database', db);
    };
    window.fixture = { set, setup, enterPassword, result: { ok: true, databases: ['demo_db', 'other_db'] } };
    window.orca.plugin.request = async (name, input) => {
      if (name === 'database.cancel') return null;
      if (name === 'database.forgetTemporary') {
        window.fixture.cleanup = (window.fixture.cleanup ?? 0) + 1;
        return null;
      }
      const remote = input?.remote;
      const jsonSafe = value => value !== undefined && (typeof value !== 'object' || !value || Object.values(value).every(jsonSafe));
      window.calls.push({
        name, database: remote?.database ?? '',
        valid: jsonSafe(input) && !('url' in input) && remote?.engine === 'mariadb'
          && !('url' in remote) && remote.host === 'unit.invalid' && remote.port === 3306
          && remote.user === 'fixture' && remote.password === 'synthetic-only' && remote.tls === true
          && remote.verifyCertificate === (window.fixture.verifyCertificate ?? false)
      });
      if (window.fixture.fail) throw window.syntheticError(input);
      if ('failure' in window.fixture) return window.fixture.failure;
      if (window.fixture.delay) return new Promise((resolve, reject) => { Object.assign(window.fixture, { resolve, reject }); });
      if (name === 'database.testConnection') {
        return window.fixture.result;
      }
      if (name === 'database.connect') return { id: 'mock-server', label: 'MariaDB', demo: false, tables: [],
        ...(input.temporary ? { temporaryHandle: crypto.randomUUID() } : {}) };
      throw Error('예상하지 못한 요청');
    };
    setup('A', database);
  }, database);
  return page;
}

const activate = (page, id) => page.evaluate(id => document.getElementById(id).click(), id);
const change = (page, id, value) => page.evaluate(([id, value]) => window.fixture.set(id, value), [id, value]);
const request = (name, database) => ({ name: 'database.' + name, database, valid: true });
const options = page => page.evaluate(() => Array.from(document.querySelectorAll('#databaseList option'), o => o.value).filter(Boolean));

async function changeMariaUrl(page, url) {
  const hasPassword = () => page.evaluate(() => document.getElementById('password').value.length > 0);
  assert.ok(await hasPassword());
  await change(page, 'url', url);
  assert.equal(await hasPassword(), false);
  await page.evaluate(() => window.fixture.enterPassword());
}

for (const db of ['', 'demo_db']) {
  test('MariaDB 테스트·적용·연결 구분 ' + (db || '서버'), async t => {
    const page = await mariaPanel(t, db);
    if (!db) await changeMariaUrl(page, 'mariadb://unit.invalid:3306');
    await activate(page, 'testConnection');
    assert.deepEqual(await calls(page), [request('testConnection', db)]);
    assert.equal(await tabs(page).count(), 0);
    assert.equal(await page.locator('#database').inputValue(), db);
    await activate(page, 'apply');
    assert.equal(await page.locator('#profiles button').count(), 1);
    assert.equal((await calls(page)).length, 1);
    await activate(page, 'open');
    assert.deepEqual(await calls(page), [request('testConnection', db), request('connect', db)]);
    assert.equal(await tabs(page).count(), 1);
    assert.equal(await page.locator('.db-tree-row[data-key]').count(), 0);
  });
}

test('MariaDB 목록 선택과 직접 입력이 URL 및 연결 대상에 반영', async t => {
  const page = await mariaPanel(t, 'manual');
  await activate(page, 'testConnection');
  assert.equal(await page.getByRole('combobox', { name: '데이터베이스 목록' }).count(), 1);
  assert.deepEqual(await options(page), ['demo_db', 'other_db']);
  assert.equal(await page.locator('#database').inputValue(), 'manual');
  assert.ok(await page.locator('#databaseList').isEnabled());
  await change(page, 'databaseList', 'demo_db');
  assert.equal(await page.locator('#database').inputValue(), 'demo_db');
  assert.equal(await page.locator('#url').inputValue(), 'mariadb://unit.invalid:3306/demo_db');
  await activate(page, 'testConnection');
  assert.deepEqual((await calls(page)).at(-1), request('testConnection', 'demo_db'));
  await change(page, 'database', 'manual db');
  assert.equal(await page.locator('#url').inputValue(), 'mariadb://unit.invalid:3306/manual%20db');
  await activate(page, 'open');
  assert.deepEqual((await calls(page)).at(-1), request('connect', 'manual db'));
});

for (const unavailable of [false, true]) {
  test('MariaDB 직접 입력 유지 ' + (unavailable ? '목록 조회 실패' : '빈 목록'), async t => {
    const page = await mariaPanel(t, 'manual');
    await page.evaluate(flag => {
      window.fixture.result = { ok: true, databases: [], ...(flag && { databaseListUnavailable: true }) };
    }, unavailable);
    await activate(page, 'testConnection');
    assert.deepEqual(await options(page), []);
    assert.equal(await page.locator('#database').inputValue(), 'manual');
    const notice = await page.locator('#notice').innerText();
    assert.match(notice, /연결 테스트 성공/);
    assert.match(notice, unavailable ? /목록 조회 실패/ : /없습니다|비어/);
    await change(page, 'database', 'direct');
    await activate(page, 'open');
    assert.deepEqual(await calls(page), [request('testConnection', 'manual'), request('connect', 'direct')]);
  });
}

const sqliteAdvice = 'SQLite 파일의 절대 경로와 파일 형식, 접근 권한을 확인하세요.';
const unknownAdvice = '원인 미확인. 연결 설정과 서버 상태를 확인한 후 다시 시도하세요.';
const advice = {
  DRIVER_LOAD: '드라이버 로드 실패. 플러그인에 해당 DB 드라이버가 설치되어 있는지 확인하세요.',
  DNS: 'DNS 이름 확인 실패. 호스트 이름과 DNS 설정을 확인하세요.',
  NETWORK: '네트워크 연결 실패. 서버 실행 상태와 포트, 방화벽 및 VPN 설정을 확인하세요.',
  TIMEOUT: '연결 시간 초과. 서버 응답 상태와 네트워크 경로를 확인한 후 다시 시도하세요.',
  TLS: 'TLS 연결 실패. 서버의 TLS 지원과 인증서의 호스트 이름, 유효기간 및 신뢰할 수 있는 CA를 확인하세요.',
  AUTH_DENIED: '인증 거부. 계정 상태와 인증 방식, 접속 허용 위치를 확인하세요.',
  DB_PERMISSION: '데이터베이스 접근 권한 부족. 선택한 데이터베이스에 대한 계정 권한을 관리자에게 확인하세요.',
  DB_NOT_FOUND: '데이터베이스를 찾을 수 없음. 데이터베이스 이름을 확인하거나 직접 지정하세요.',
  SCHEMA_LIMIT: '스키마 조회 한도 초과. 객체 수 또는 응답 용량이 한도를 넘었습니다. 관리자에게 조회 대상 범위를 줄일 수 있는지 확인하세요.',
  SCHEMA_QUERY: '스키마 조회 SQL 오류. 서버 버전과 SQL 구문 호환성, 문자 정렬 규칙을 관리자와 확인하세요.',
  CONNECTION_LIMIT: '연결 한도 초과. 사용하지 않는 연결을 닫고 관리자에게 서버의 연결 한도를 확인하세요.',
  HOST_BLOCKED: '호스트 차단. 반복 접속을 중단하고 관리자에게 차단 원인과 해제 절차를 확인하세요.',
  HOST_NOT_ALLOWED: '호스트 접속 허용 거부. 관리자에게 현재 접속 위치에 대한 계정의 허용 범위를 확인하세요.',
  CHILD_EXIT: '자식 프로세스 비정상 종료. 플러그인 실행 환경과 사용 가능한 메모리를 확인하세요.',
  INVALID_RESPONSE: '비정상 응답. 플러그인과 드라이버 버전이 호환되는지 확인하세요.',
  UNKNOWN: unknownAdvice,
};

async function assertFailure(page, action, reason) {
  const prefix = action === 'open' ? '실제 연결 실패 · ' : '연결 테스트 실패 · ';
  // 실패해도 원문과 접속값을 출력하지 않도록 문서 안에서 비교한다.
  const result = await page.evaluate(expected => {
    const matches = id => {
      const node = document.getElementById(id);
      return node.dataset.error === 'true' && node.textContent === expected;
    };
    return {
      notice: matches('notice'), status: matches('status'),
      clean: !/RAW_MARKER|STACK_MARKER|unit\.invalid|synthetic-only|demo_db|fixture|3306|synthetic\\/i.test(document.body.textContent),
      open: document.getElementById('sources').open
    };
  }, prefix + reason);
  assert.deepEqual(result, { notice: true, status: true, clean: true, open: true });
}

// 검사 이름과 단언에는 고정된 분류만 사용하고 응답 내용은 출력하지 않는다.
function failureCase(label, reason, testResult, connectResult = testResult) {
  test('MariaDB 연결 실패 구분 ' + label, async t => {
    const page = await mariaPanel(t, 'demo_db');
    for (const [action, response] of [['testConnection', testResult], ['open', connectResult]]) {
      await page.evaluate(value => {
        if (value === undefined) window.fixture.fail = true;
        else window.fixture.failure = value;
      }, response);
      await activate(page, action);
      await assertFailure(page, action, reason);
      assert.equal(await tabs(page).count(), 0);
      assert.equal(await page.locator('#profiles button').count(), 0);
      assert.ok(await page.locator('#run').isDisabled());
      assert.ok(await page.locator('#tls').isChecked());
    }
    const cleanup = !connectResult || connectResult.ok !== false;
    assert.equal(await page.evaluate(() => window.fixture.cleanup ?? 0), cleanup ? 1 : 0);
    assert.ok(await page.evaluate(() => window.calls.length === 2 &&
      window.calls.every((c, i) => c.name === ['database.testConnection', 'database.connect'][i] && c.valid)));
  });
}

for (const [code, reason] of Object.entries(advice)) failureCase(code, reason, { ok: false, code });
for (const [stage, label] of Object.entries({
  DRIVER_LOAD: '드라이버 로드 단계', CONNECT: '서버 연결 단계',
  SCHEMA: '스키마 조회 단계', CHILD_PROCESS: '자식 프로세스 단계'
})) {
  failureCase(label, unknownAdvice.replace('원인 미확인', '원인 미확인 (' + label + ')'), { ok: false, code: 'UNKNOWN', stage });
}
failureCase('SDK', '요청 처리 실패. 플러그인 실행 상태를 확인한 후 다시 시도하세요.');
failureCase('미허용', unknownAdvice, { ok: false, code: 'RAW_MARKER', stage: 'STACK_MARKER' });
failureCase('코드 누락', unknownAdvice, { ok: false });
failureCase('미등록 코드의 단계 무시', unknownAdvice, { ok: false, code: 'RAW_MARKER', stage: 'CONNECT' });
failureCase('코드 숫자', unknownAdvice, { ok: false, code: 1040 });
failureCase('코드 배열', unknownAdvice, { ok: false, code: ['DNS'] });
failureCase('코드 객체', unknownAdvice, { ok: false, code: { message: 'RAW_MARKER', stack: 'STACK_MARKER' } });
failureCase('미허용 단계', unknownAdvice, { ok: false, code: 'UNKNOWN', stage: 'RAW_MARKER' });
failureCase('단계 배열', unknownAdvice, { ok: false, code: 'UNKNOWN', stage: ['CONNECT'] });
failureCase('단계 객체', unknownAdvice, { ok: false, code: 'UNKNOWN', stage: { message: 'RAW_MARKER' } });
failureCase('분류된 오류의 단계 무시', advice.DNS, { ok: false, code: 'DNS', stage: 'SCHEMA' });

const invalid = advice.INVALID_RESPONSE;
const server = { id: 'mock-server', label: 'RAW_MARKER', demo: false, tables: [] };
failureCase('형식오류', invalid, { code: 'DNS', message: 'RAW_MARKER' });
failureCase('응답 누락', invalid, null);
failureCase('응답 문자열', invalid, 'RAW_MARKER');
failureCase('응답 배열', invalid, ['RAW_MARKER']);
failureCase('응답 불리언', invalid, true);
failureCase('목록 누락과 숫자 식별자', invalid, { ok: true }, { ...server, id: 123 });
failureCase('목록 항목과 연결 정보 누락', invalid,
  { ok: true, databases: ['RAW_MARKER', 42] }, { id: 'mock-server', tables: [] });
failureCase('목록 오류 표시와 테이블 형식', invalid,
  { ok: true, databases: [], databaseListUnavailable: 'RAW_MARKER' },
  { ...server, tables: [{ name: 'RAW_MARKER', kind: 'table', ddl: 42 }] });
failureCase('목록 객체와 연결 상태 형식', invalid,
  { ok: true, databases: { message: 'RAW_MARKER' } }, { ...server, demo: 'false' });
failureCase('성공 응답에 오류 정보 혼입', invalid,
  { ok: true, databases: [], message: 'RAW_MARKER' }, { ...server, ok: true });

for (const [action, close] of [['testConnection', false], ['testConnection', true], ['open', true]]) {
  test('MariaDB 늦은 실패 무시 ' + action + (close ? ' 닫기' : ' 수정'), async t => {
    const page = await mariaPanel(t, 'demo_db');
    await page.evaluate(() => { window.fixture.delay = true; });
    await activate(page, action);
    assert.equal((await calls(page)).length, 1);
    if (close) await activate(page, 'closeSources');
    else await change(page, 'host', 'changed.invalid');
    assert.equal(await page.locator('#sources').isVisible(), !close);
    const unchanged = await page.evaluate(async () => {
      const messages = () => [...document.querySelectorAll('#notice, #status')].map(n => n.textContent);
      const before = messages();
      window.fixture.resolve({ ok: false, code: 'AUTH_DENIED' });
      await new Promise(resolve => setTimeout(resolve, 0));
      return messages().every((text, i) => text === before[i]);
    });
    assert.ok(unchanged);
    assert.equal(await tabs(page).count(), 0);
    assert.deepEqual(await options(page), []);
  });
}

for (const failure of [false, true]) {
  test('MariaDB 지연 중 전환 차단과 해제 후 초기화 ' + (failure ? '실패' : '성공'), async t => {
    const page = await mariaPanel(t, 'first');
    await activate(page, 'apply');
    await activate(page, 'closeSources');
    await page.evaluate(() => {
      window.fixture.setup('B', 'second');
      window.fixture.delay = true;
    });
    await activate(page, 'testConnection');
    assert.ok(await page.locator('#open').isDisabled());
    const switchSource = () => page.evaluate(() => document.querySelector('#profiles button').click());
    await switchSource();
    assert.equal(await page.locator('#sourceName').inputValue(), 'B');
    assert.equal(await page.locator('#database').inputValue(), 'second');
    assert.deepEqual(await calls(page), [request('testConnection', 'second')]);
    await page.evaluate(fail => {
      if (fail) window.fixture.reject(window.syntheticError({}));
      else window.fixture.resolve({ ok: true, databases: ['only_b'] });
    }, failure);
    assert.ok(await page.locator('#open').isEnabled());
    assert.deepEqual(await options(page), failure ? [] : ['only_b']);
    assert.ok(await page.evaluate(fail => document.getElementById('notice').textContent.includes(fail ? '실패' : '성공'), failure));
    await switchSource();
    assert.equal(await page.locator('#sourceName').inputValue(), 'A');
    assert.deepEqual(await options(page), []);
    assert.ok(await page.evaluate(() => document.getElementById('notice').textContent === ''));
    assert.equal(await page.locator('#database').inputValue(), 'first');
    assert.equal(await page.locator('#url').inputValue(), 'mariadb://unit.invalid:3306/first');
    assert.deepEqual(await calls(page), [request('testConnection', 'second')]);
    assert.equal(await tabs(page).count(), 0);
  });
}

test('MariaDB 목록에서 선택한 대상을 바로 연결', async t => {
  const page = await mariaPanel(t);
  await activate(page, 'testConnection');
  await change(page, 'databaseList', 'other_db');
  await activate(page, 'open');
  assert.deepEqual(await calls(page), [request('testConnection', ''), request('connect', 'other_db')]);
});

test('MariaDB 설정 수정 뒤 늦게 도착한 목록과 성공 문구 무시', async t => {
  const page = await mariaPanel(t, 'first');
  await page.evaluate(() => { window.fixture.delay = true; });
  await activate(page, 'testConnection');
  assert.ok(await page.locator('#host').isEnabled());
  await change(page, 'host', 'changed.invalid');
  const state = () => page.locator('#notice, #status').allTextContents();
  const before = await state();
  await page.evaluate(() => window.fixture.resolve({ ok: true, databases: ['stale_db'] }));
  assert.deepEqual(await state(), before);
  assert.deepEqual(await options(page), []);
  assert.doesNotMatch(await page.locator('#notice').innerText(), /성공/);
  assert.equal(await page.locator('#url').inputValue(), 'mariadb://changed.invalid:3306/first');
  assert.ok(await page.locator('#testConnection').isEnabled());
});

test('MariaDB 다른 소스를 열면 이전 목록과 선택 초기화', async t => {
  const page = await mariaPanel(t, 'first');
  await activate(page, 'apply');
  await activate(page, 'closeSources');
  await page.evaluate(() => window.fixture.setup('B', 'second'));
  await activate(page, 'testConnection');
  assert.ok((await options(page)).includes('other_db'));
  await page.evaluate(() => document.querySelector('#profiles button').click());
  assert.equal(await page.locator('#sourceName').inputValue(), 'A');
  assert.deepEqual(await options(page), []);
  assert.equal(await page.locator('#database').inputValue(), 'first');
});

test('MariaDB URL 역방향 DB명 반영과 목록 동기화', async t => {
  const page = await mariaPanel(t, 'first');
  await changeMariaUrl(page, 'mariadb://unit.invalid:3306/demo_db');
  assert.equal(await page.locator('#database').inputValue(), 'demo_db');
  await activate(page, 'testConnection');
  assert.equal(await page.locator('#databaseList').inputValue(), 'demo_db');
  await change(page, 'database', 'other_db');
  assert.equal(await page.locator('#databaseList').inputValue(), 'other_db');
  await changeMariaUrl(page, 'mariadb://unit.invalid:3306');
  assert.equal(await page.locator('#database').inputValue(), '');
  assert.deepEqual(await options(page), []);
  await activate(page, 'open');
  assert.deepEqual(await calls(page), [request('testConnection', 'demo_db'), request('connect', '')]);
});

// 연결 응답에는 권한을 추가하지 않고 전송 시점의 옵션만 관찰한다.
async function permissionPanel(t) {
  const page = await mariaPanel(t, 'demo_db');
  await page.evaluate(() => {
    const request = window.orca.plugin.request;
    window.audit = [];
    window.orca.plugin.request = async (name, input = {}) => {
      const op = name.slice('database.'.length);
      window.audit.push({ op, readOnly: input.readOnly, keys: Object.keys(input).sort(), token: input.token });
      if (op === 'forgetTemporary' || op === 'cancel') return null;
      if (op === 'prepareWrite') return {
        token: 'permit-' + window.audit.length, sql: input.sql, label: 'MariaDB', expiresAt: Date.now() + 10000
      };
      if (op === 'commitWrite') return { columns: [], rows: [], elapsedMs: 1, readOnly: false, changed: 1, truncated: false };
      return request(name, input);
    };
  });
  return page;
}
const audit = page => page.evaluate(() => window.audit);
const permission = page => page.locator('input#readOnly[type=checkbox]');
const connection = page => page.locator('#connection').innerText();

test('권한 기본값과 목록 선택 후 소스별 설정 독립', async t => {
  const page = await permissionPanel(t);
  assert.ok(await permission(page).isChecked());
  await activate(page, 'testConnection');
  await change(page, 'databaseList', 'other_db');
  assert.ok(await permission(page).isChecked());
  await activate(page, 'apply');
  await activate(page, 'closeSources');
  await page.evaluate(() => window.fixture.setup('B', 'manual'));
  assert.ok(await permission(page).isChecked());
  await activate(page, 'readOnly');
  await activate(page, 'testConnection');
  await change(page, 'databaseList', 'demo_db');
  assert.equal(await permission(page).isChecked(), false);
  await activate(page, 'apply');
  for (const [name, expected] of [['A', true], ['B', false]]) {
    await page.evaluate(name => [...document.querySelectorAll('#profiles button')].find(b => b.textContent === name).click(), name);
    assert.equal(await permission(page).isChecked(), expected);
  }
  assert.deepEqual((await audit(page)).map(c => [c.op, c.readOnly]), [['testConnection', true], ['testConnection', false]]);
  assert.equal(await tabs(page).count(), 0);
});

test('권한 읽기 전용 연결과 테스트의 세션 유지, 변경 뒤 명시적 재연결', async t => {
  const page = await permissionPanel(t);
  await activate(page, 'open');
  assert.match(await connection(page), /읽기 전용/);
  assert.ok(await page.locator('#write').isDisabled());
  await activate(page, 'write');
  assert.equal(await page.locator('#write').isChecked(), false);
  await activate(page, 'editSource');
  await activate(page, 'testConnection');
  assert.match(await connection(page), /읽기 전용/);
  assert.deepEqual((await audit(page)).map(c => [c.op, c.readOnly]), [['connect', true], ['testConnection', true]]);
  await activate(page, 'readOnly');
  assert.equal((await audit(page)).at(-1).op, 'forgetTemporary');
  assert.ok(await page.locator('#run').isDisabled());
  assert.match(await connection(page), /연결 필요|재연결|다시 연결/);
  await activate(page, 'testConnection');
  assert.ok(await page.locator('#run').isDisabled());
  await activate(page, 'open');
  assert.deepEqual((await audit(page)).slice(-2).map(c => [c.op, c.readOnly]), [['testConnection', false], ['connect', false]]);
  assert.match(await connection(page), /쓰기|변경/);
  assert.ok(await page.locator('#write').isEnabled());
  assert.equal(await page.locator('#write').isChecked(), false);
});

test('권한 쓰기 재연결 후 매번 별도 승인과 승인 재사용 방지', async t => {
  const page = await permissionPanel(t);
  await activate(page, 'readOnly');
  await activate(page, 'open');
  // 요청 전 활성 소스와 고정된 테스트 DB를 기대값으로 사용한다.
  await page.evaluate(() => {
    const request = window.orca.plugin.request;
    window.orca.plugin.request = (name, input, ...rest) => {
      if (name === 'database.prepareWrite') window.writeTarget = structuredClone(input.target);
      return request(name, input, ...rest);
    };
  });
  const prepare = async () => {
    const sourceId = await page.locator('#tables .db-tree-row.is-active').getAttribute('data-source');
    assert.ok(sourceId);
    await page.evaluate(() => { window.writeTarget = null; });
    await change(page, 'sql', 'UPDATE products SET id = 42;');
    await activate(page, 'write');
    await activate(page, 'run');
    assert.ok(await page.locator('#confirm').isVisible());
    const log = await audit(page);
    assert.equal(log.at(-1).op, 'prepareWrite');
    assert.deepEqual(log.at(-1).keys, ['connectionId', 'sql', 'target']);
    assert.deepEqual(await page.evaluate(() => window.writeTarget), { sourceId, database: 'demo_db' });
    return 'permit-' + log.length;
  };
  await prepare();
  await activate(page, 'reject');
  await activate(page, 'editSource');
  await activate(page, 'readOnly');
  await activate(page, 'open');
  assert.ok(await page.locator('#write').isDisabled());
  await activate(page, 'editSource');
  await activate(page, 'readOnly');
  await activate(page, 'open');
  await activate(page, 'approve');
  assert.equal((await audit(page)).filter(c => c.op === 'commitWrite').length, 0);
  const approved = [];
  for (let i = 0; i < 2; i++) {
    approved.push(await prepare());
    assert.equal((await audit(page)).filter(c => c.op === 'commitWrite').length, i);
    await activate(page, 'approve');
    await activate(page, 'approve');
    assert.equal(await page.locator('#write').isChecked(), false);
  }
  const commits = (await audit(page)).filter(c => c.op === 'commitWrite');
  assert.deepEqual(commits.map(c => c.token), approved);
  for (const commit of commits) assert.deepEqual(commit.keys, ['token']);
});

test('SQLite 샘플 진입 버튼 제거', async t => {
  const page = await panel(t, 1200, 800);
  assert.equal(await page.locator('#sample, #demo, [data-action="sample"]').count(), 0);
  assert.equal(await page.getByRole('button', { name: /샘플/ }).count(), 0);
  assert.deepEqual(await calls(page), []);
});

for (const path of ['', '   ']) {
  for (const action of ['testConnection', 'apply', 'open']) {
    test('SQLite ' + (path ? '공백' : '빈') + ' 경로 차단 ' + action, async t => {
      const page = await panel(t, 1200, 800);
      await configureFixture(page, path);
      await activate(page, action);
      assert.deepEqual(await calls(page), []);
      assert.equal(await tabs(page).count(), 0);
      assert.equal(await page.locator('#profiles button').count(), 0);
      assert.match(await page.locator('#notice').innerText(), /SQLite 파일.*절대 경로.*입력/);
    });
  }
}

test('권한 SQLite 파일 연결 테스트와 기본 읽기 전용 연결', async t => {
  const page = await panel(t, 1200, 800);
  await configureFixture(page);
  await activate(page, 'testConnection');
  assert.equal(await tabs(page).count(), 0);
  assert.match(await page.locator('#notice').innerText(), /연결 테스트 성공/);
  await activate(page, 'open');
  assert.deepEqual((await calls(page)).map(c => [c.op, c.path, c.readOnly]), [
    ['testConnection', fixturePath, true], ['connect', fixturePath, true]
  ]);
  assert.equal(await tabs(page).count(), 1);
  assert.ok(await page.locator('#write').isDisabled());
  assert.match(await connection(page), /읽기 전용/);
});


// 실제로는 확인창이 설정 화면을 잠근다. 지연된 설정 이벤트가 도착하는 경우도 검사한다.
test('권한 변경 이벤트가 대기 중인 승인 무효화', async t => {
  const page = await permissionPanel(t);
  await activate(page, 'readOnly');
  await activate(page, 'open');
  await change(page, 'sql', 'UPDATE products SET id = 42;');
  await activate(page, 'write');
  await activate(page, 'run');
  assert.ok(await page.locator('#confirm').isVisible());
  await page.evaluate(() => {
    const field = document.getElementById('readOnly');
    field.checked = true;
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  assert.ok(await page.locator('#confirm').isHidden());
  assert.ok(await page.locator('#run').isDisabled());
  await activate(page, 'approve');
  assert.deepEqual((await audit(page)).map(c => c.op), ['connect', 'prepareWrite', 'forgetTemporary']);
});


// 각 검사에서 만든 패널끼리만 공유하는 메모리 저장소다.
const retiredPrefix = 'database.retired.v1.';
function retiredKey({ sourceId, credentialRef }) {
  return retiredPrefix + sourceId + '.' + credentialRef;
}

function validRetired(record) {
  return record && Object.keys(record).sort().join() === 'binding,credentialRef,sourceId' &&
    /^[a-f0-9]{64}$/.test(record.binding);
}
function sourceStore() {
  const entries = new Map(), retired = new Map();
  const store = {
    entries, retired, tracking: [], pages: new Set(), writes: 0, reads: 0, fail: false, safe: true,
    themeWrites: 0, themeReads: 0,
    async request(page, op, key, value) {
      if (key?.startsWith(retiredPrefix)) {
        store.tracking.push(op);
        if (op === 'get') return retired.get(key) ?? null;
        if (op === 'delete') retired.delete(key);
        else {
          store.safe &&= op === 'set' && validRetired(value) && key === retiredKey(value) &&
            store.vault?.get(value.credentialRef)?.binding === value.binding;
          if (!store.safe) throw Error();
          retired.set(key, value);
        }
        return;
      }
      if (key === 'database.theme.v1') {
        if (op === 'get') { store.themeReads++; return store.theme ?? null; }
        store.themeWrites++;
        store.safe &&= op === 'set' && ['system', 'light', 'dark'].includes(value);
        if (store.themeFail || !store.safe) throw new Error('테마 저장 실패');
        store.theme = value;
        for (const peer of store.pages) {
          if (peer !== page) await peer.evaluate(key => window.sourceChanged?.({ key }), key);
        }
        return;
      }
      if (op === 'keys') {
        store.reads++;
        if (store.mode === 'empty' && store.writes > 1) return [];
        return [...entries.keys(), ...retired.keys()];
      }
      if (op === 'get' && store.unreadable === key) {
        store.unreadable = undefined;
        return null;
      }
      if (op === 'get') return store.mode === 'missing' && store.writes > 1 ? null : entries.get(key) ?? null;
      store.writes++;
      store.events?.push(op);
      if (op === 'set') {
        const allowed = ['id', 'name', 'driver', 'readOnly', ...(value.driver === 'sqlite'
          ? ['path'] : ['host', 'port', 'user', 'database', 'tls', 'verifyCertificate', 'credentialRef', 'credentialCaHash'])];
        store.safe &&= /^database\.source\.v1\.[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(key) &&
          key === 'database.source.v1.' + value.id && Object.keys(value).every(k => allowed.includes(k)) &&
          !/PASSWORD_MARKER|KEY_MARKER|SESSION_MARKER|TICKET_MARKER|:\/\/|●/.test(JSON.stringify(value));
      }
      if (!store.safe || store.fail) throw Error('STORE_MARKER');
      if (store.mode === 'noop') return;
      if (store.pause) await store.pause;
      if (op === 'delete') entries.delete(key);
      else entries.set(key, value);
      if (store.failReadAfterWrite && op === 'set') {
        store.unreadable = key;
        store.failReadAfterWrite = false;
      }
      for (const peer of store.pages) {
        if (peer !== page) await peer.evaluate(key => { window.sourceChanged?.({ key }); }, key);
      }
    }
  };
  return store;
}

async function storedPanel(t, store) {
  const page = await panel(t, 1200, 800, store);
  await ready(page);
  await page.waitForFunction(count => document.querySelectorAll('#tables [data-source]').length === count, store.entries.size);
  return page;
}

async function ready(page) {
  await page.waitForFunction(() => window.sourceChanged && !document.getElementById('editSource').disabled);
}

async function saveForm(page, action = 'saveSource') {
  await activate(page, action);
  if (action === 'removeProfile') {
    assert.ok(await page.evaluate(() => document.getElementById('deleteDialog').open));
    await activate(page, 'confirmDelete');
  }
  await ready(page);
}

// 저장 검사에서는 실제 설정과 무관한 값만 문서 안에서 생성하고 판정 결과만 반환한다.
async function sourceForm(page, name, sqlite = false) {
  await page.evaluate(() => window.newSource());
  await page.evaluate(({ name, sqlite }) => {
    const set = (id, value) => {
      const node = document.getElementById(id);
      node.value = value;
      node.dispatchEvent(new Event('input', { bubbles: true }));
      node.dispatchEvent(new Event('change', { bubbles: true }));
    };
    set('sourceName', name);
    set('engine', sqlite ? 'sqlite' : 'mariadb');
    if (sqlite) {
      set('path', 'C:\\synthetic\\saved.sqlite');
    } else {
      set('host', 'example.invalid');
      set('port', '4407');
      set('user', 'synthetic_user');
      set('password', '');
      set('ca', 'KEY_MARKER');
      set('database', '');
      document.getElementById('readOnly').click();
    }
  }, { name, sqlite });
}

async function chooseSource(page, name, inDialog = false) {
  if (!inDialog) await activate(page, 'editSource');
  const picked = await page.evaluate(name => {
    const item = [...document.querySelectorAll('#profiles button')].find(node => node.textContent.trim() === name);
    item?.click();
    return !!item;
  }, name);
  assert.ok(picked);
}

async function reopen(page, store) {
  const reads = store.reads;
  await page.reload();
  await ready(page);
  await page.waitForFunction(count => document.querySelectorAll('#tables [data-source]').length === count, store.entries.size);
  assert.ok(store.reads > reads);
  assert.equal(await tabs(page).count(), 0);
  assert.equal((await calls(page)).length, 0);
}

test('소스 저장 연결 없이 원격 및 SQLite 설정 복원', async t => {
  const store = sourceStore();
  const page = await storedPanel(t, store);
  await sourceForm(page, 'A');
  await saveForm(page);
  assert.ok(store.safe && store.entries.size === 1);
  await activate(page, 'closeSources');
  await sourceForm(page, 'B', true);
  await saveForm(page);
  assert.ok(store.safe && store.entries.size === 2);
  assert.equal((await calls(page)).length, 0);
  await reopen(page, store);
  await chooseSource(page, 'A');
  assert.ok(await page.evaluate(() => {
    const get = id => document.getElementById(id);
    return get('sourceName').value === 'A' && get('engine').value === 'mariadb' &&
      get('host').value === 'example.invalid' && get('port').value === '4407' &&
      get('user').value === 'synthetic_user' && !get('database').value && get('tls').checked &&
      !get('readOnly').checked && !get('password').value && !get('ca').value;
  }));
  await page.evaluate(() => { document.getElementById('password').value = 'PASSWORD_MARKER'; });
  await chooseSource(page, 'B', true);
  assert.ok(await page.evaluate(() => {
    const get = id => document.getElementById(id);
    return get('engine').value === 'sqlite' && get('path').value === 'C:\\synthetic\\saved.sqlite' &&
      get('readOnly').checked && !get('password').value;
  }));
  await chooseSource(page, 'A', true);
  assert.ok(await page.evaluate(() => !document.getElementById('password').value));
  assert.equal((await calls(page)).length, 0);
});

test('소스 저장 실패한 접속 뒤 명시 저장과 취소', async t => {
  const store = sourceStore();
  const page = await storedPanel(t, store);
  await sourceForm(page, 'A');
  await page.evaluate(() => {
    window.orca.plugin.request = async name => {
      window.calls.push({ name });
      return { ok: false, code: 'AUTH_DENIED' };
    };
  });
  await activate(page, 'testConnection');
  await activate(page, 'open');
  assert.equal((await calls(page)).length, 2);
  assert.ok(await page.evaluate(() => document.getElementById('notice').dataset.error === 'true'));
  assert.equal(store.writes, 0);
  await saveForm(page);
  assert.ok(store.safe && store.entries.size === 1 && store.writes === 1);
  assert.equal((await calls(page)).length, 2);
  assert.ok(await page.locator('#sources').isVisible());
  await rename(page, 'discard');
  await activate(page, 'closeSources');
  await reopen(page, store);
  await chooseSource(page, 'A');
  assert.equal(store.writes, 1);
});

async function rename(page, name) {
  await page.evaluate(name => {
    const field = document.getElementById('sourceName');
    field.value = name;
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }, name);
}

test('소스 저장 동명 UUID별 수정과 삭제', async t => {
  const store = sourceStore();
  const page = await storedPanel(t, store);
  await sourceForm(page, 'A');
  await saveForm(page);
  const [first] = store.entries.keys();
  await activate(page, 'duplicateProfile');
  assert.ok(await page.evaluate(() => !document.getElementById('password').value));
  await rename(page, 'A');
  await saveForm(page);
  const [, second] = store.entries.keys();
  assert.ok(store.safe && second && second !== first && store.entries.get(second).name === 'A');
  await reopen(page, store);
  assert.equal(await page.locator('#tables [data-source]').count(), 2);
  await activate(page, 'editSource');
  await page.evaluate(id => document.querySelector('#profiles [data-source="' + id + '"]').click(), store.entries.get(first).id);
  await rename(page, 'updated');
  await saveForm(page);
  assert.ok(store.entries.size === 2 && store.entries.get(first)?.name === 'updated' && store.entries.get(second)?.name === 'A');
  await saveForm(page, 'removeProfile');
  assert.ok(store.entries.size === 1 && store.entries.has(second));
  await reopen(page, store);
  await chooseSource(page, 'A');
});

test('소스 저장 오류 시 편집값과 저장 목록 보존', async t => {
  const store = sourceStore();
  const page = await storedPanel(t, store);
  await sourceForm(page, 'A');
  await saveForm(page);
  await rename(page, 'edited');
  store.fail = true;
  await saveForm(page);
  assert.ok(store.writes === 2 && store.entries.size === 1 && [...store.entries.values()][0].name === 'A');
  assert.ok(await page.evaluate(() => document.getElementById('sourceName').value === 'edited' &&
    document.getElementById('notice').dataset.error === 'true' && !document.body.textContent.includes('STORE_MARKER')));
  assert.equal(await page.locator('#profiles button').count(), 1);
});

test('소스 저장 다른 패널 수정 반영과 이전 편집본 덮어쓰기 방지', async t => {
  const store = sourceStore();
  const page = await storedPanel(t, store);
  await sourceForm(page, 'A');
  await saveForm(page);
  await rename(page, 'draft');
  const peer = await storedPanel(t, store);
  await chooseSource(peer, 'A');
  await rename(peer, 'changed');
  await saveForm(peer);
  await page.waitForFunction(() => [...document.querySelectorAll('#tables [data-source]')].some(n => n.textContent.trim() === 'changed'));
  assert.ok(await page.evaluate(() => document.getElementById('sourceName').value === 'draft'));
  await saveForm(page);
  assert.ok(store.writes === 2 && store.entries.size === 1 && [...store.entries.values()][0].name === 'changed');
  assert.equal((await calls(page)).length + (await calls(peer)).length, 0);
});

test('소스 저장 적용만으로 쓰지 않고 명시 연결 성공 시 설정만 저장', async t => {
  const store = sourceStore();
  const page = await storedPanel(t, store);
  await sourceForm(page, 'B', true);
  await activate(page, 'apply');
  assert.equal(store.writes, 0);
  await saveForm(page, 'open');
  assert.equal(await tabs(page).count(), 1);
  assertSavedFixture(store);
  await reopen(page, store);
  assert.equal(await page.locator('#tables [data-source]:not([data-key])').count(), 1);
});


for (const [mode, action] of [['empty', 'saveSource'], ['missing', 'saveSource'], ['noop', 'saveSource'], ['noop', 'removeProfile']]) {
  test('소스 저장 재조회 불일치 ' + mode + ' ' + action, async t => {
    const store = sourceStore();
    const page = await storedPanel(t, store);
    await sourceForm(page, 'A');
    await saveForm(page);
    await rename(page, 'edited');
    store.mode = mode;
    await saveForm(page, action);
    assert.equal(store.writes, 2);
    const result = await page.evaluate(() => ({
      error: document.getElementById('notice').dataset.error === 'true',
      edited: document.getElementById('sourceName').value === 'edited',
      retained: document.querySelector('#profiles button')?.textContent.trim() === 'A' &&
        document.querySelector('#tables [data-source]')?.textContent.trim() === 'A'
    }));
    assert.deepEqual(result, { error: true, edited: true, retained: true });
  });
}

test('소스 저장 검증 실패 후 늦은 자체 변경 알림에도 기존 행 유지', async t => {
  const store = sourceStore();
  const page = await storedPanel(t, store);
  await sourceForm(page, 'A');
  await saveForm(page);
  const [key] = store.entries.keys();
  await rename(page, 'edited');
  store.mode = 'missing';
  await saveForm(page);
  assert.ok(store.entries.get(key)?.name === 'edited');
  assert.ok(await page.evaluate(() => document.getElementById('notice').dataset.error === 'true'));

  // 실패 안내가 나온 뒤 같은 패널에 알림을 보내고, 해당 키의 재조회가 끝난 다음 검사한다.
  await page.evaluate(key => {
    const storage = window.orca.storage;
    const get = storage.get;
    storage.get = async requested => {
      const value = await get(requested);
      if (requested === key && value === null) window.recheckedMissingSource = true;
      return value;
    };
    window.sourceChanged({ key });
  }, key);
  await page.waitForFunction(() => window.recheckedMissingSource);
  assert.ok(await page.evaluate(() => {
    const retained = selector => {
      const rows = document.querySelectorAll(selector);
      return rows.length === 1 && rows[0].textContent.trim() === 'A';
    };
    return retained('#profiles button') && retained('#tables [data-source]') &&
      document.getElementById('sourceName').value === 'edited' &&
      document.getElementById('notice').dataset.error === 'true';
  }));
  assert.equal(store.writes, 2);
  assert.equal((await calls(page)).length, 0);
});

test('소스 저장 미지원 시 수동 연결 유지', async t => {
  const page = await panel(t, 1200, 800);
  await configureFixture(page);
  await activate(page, 'saveSource');
  assert.ok(await page.evaluate(() => document.getElementById('saveSource').disabled ||
    document.getElementById('notice').dataset.error === 'true'));
  await activate(page, 'open');
  assert.equal(await tabs(page).count(), 1);
  assert.equal((await calls(page)).length, 1);
});

test('소스 저장 중 중복 요청 차단과 설정 필드 복원', async t => {
  const store = sourceStore();
  const page = await storedPanel(t, store);
  await sourceForm(page, 'A');
  await page.evaluate(() => {
    const db = document.getElementById('database');
    db.value = 'inventory';
    db.dispatchEvent(new Event('input', { bubbles: true }));
    document.getElementById('tls').click();
  });
  let release;
  store.pause = new Promise(resolve => { release = resolve; });
  try {
    await activate(page, 'saveSource');
    assert.ok(await page.locator('#saveSource').isDisabled());
    await activate(page, 'saveSource');
  } finally { release(); }
  await ready(page);
  assert.equal(store.writes, 1);
  assert.ok(store.safe);
  await reopen(page, store);
  await chooseSource(page, 'A');
  assert.ok(await page.evaluate(() => !document.getElementById('tls').checked &&
    document.getElementById('database').value === 'inventory'));
});

test('소스 저장 허용되지 않은 필드와 잘못된 키 복원 거부', async t => {
  const store = sourceStore();
  const id = crypto.randomUUID();
  const row = { id, name: 'A', driver: 'sqlite', path: fixturePath, readOnly: true };
  store.entries.set('database.source.v1.' + id, { ...row, password: 'PASSWORD_MARKER' });
  store.entries.set('database.source.v1.' + crypto.randomUUID(), row);
  store.entries.set('unrelated.' + id, row);
  const page = await panel(t, 1200, 800, store);
  await ready(page);
  await sourceForm(page, 'B', true);
  await saveForm(page);
  assert.ok(store.safe && store.entries.size === 4);
  assert.equal(await page.locator('#profiles button').count(), 1);
  assert.equal(await page.locator('#tables [data-source]').count(), 1);
  assert.equal((await calls(page)).length, 0);
});


// 전송한 접속값과 CA는 브라우저 안에서만 비교한다.
async function tlsForm(t, tls, verify, withCa = true) {
  const page = await mariaPanel(t);
  await activate(page, 'ssl');
  if (verify) await activate(page, 'verifyCertificate');
  if (!tls) await activate(page, 'tls');
  if (withCa) await change(page, 'ca', 'KEY_MARKER');
  await page.evaluate(({ tls, verify, withCa }) => {
    const request = window.orca.plugin.request;
    window.fixture.verifyCertificate = verify;
    // 오류 노출 검사용 표식과 정상적인 목록의 이름을 분리한다.
    window.fixture.result.databases = ['alternate_db', 'other_db'];
    window.fixture.secure = true;
    window.orca.plugin.request = async (name, input) => {
      if (name === 'database.forgetTemporary') {
        window.fixture.forgotten = true;
        return null;
      }
      const remote = input?.remote;
      window.fixture.secure &&= remote?.tls === tls && remote.verifyCertificate === verify &&
        (tls && verify && withCa ? remote.ca === 'KEY_MARKER' : !Object.hasOwn(remote, 'ca'));
      const result = await request(name, input);
      if (name === 'database.connect' && result.id && remote.database) {
        result.tables = Array.from({ length: window.fixture.count ?? 1 }, (_, index) => ({
          name: 'products' + index, key: 'table:' + remote.database.length + ':' + remote.database + 'products' + index,
          kind: 'table', ddl: '', schema: remote.database
        }));
      }
      return result;
    };
  }, { tls, verify, withCa });
  return page;
}

async function selectDatabase(page, target = 'other_db') {
  await activate(page, 'general');
  await activate(page, 'testConnection');
  assert.ok(await page.evaluate(() => window.calls.length === 1 && window.calls[0].valid &&
    !window.calls[0].database && window.calls[0].name === 'database.testConnection'));
  assert.equal(await tabs(page).count(), 0);
  await change(page, 'databaseList', target);
}

async function checkTarget(page, target = 'other_db') {
  assert.ok(await page.evaluate(target => window.fixture.secure && window.calls.length === 2 &&
    window.calls[1].name === 'database.connect' && window.calls[1].valid &&
    window.calls[1].database === target, target));
}

test('TLS 신규 원격 기본값과 검증 해제 경고', async t => {
  const page = await mariaPanel(t);
  await activate(page, 'ssl');
  for (const driver of ['mariadb', 'mysql', 'postgres']) {
    await change(page, 'engine', driver);
    await activate(page, 'ssl');
    assert.ok(await page.locator('#tls').isChecked());
    assert.equal(await page.locator('#verifyCertificate').isChecked(), false);
    assert.ok(await page.locator('#tlsWarning').isVisible());
    assert.ok(await page.evaluate(() => {
      const warning = document.getElementById('tlsWarning').innerText;
      return /서버.*신원/.test(warning) && /중간자 공격/.test(warning);
    }));
  }
});

for (const [verify, withCa] of [[false, true], [true, true], [true, false]]) {
  test('TLS 목록 선택 후 연결 검증 ' + verify + ' CA ' + withCa, async t => {
    const page = await tlsForm(t, true, verify, withCa);
    if (!verify) await page.evaluate(() => { window.fixture.count = 500; });
    assert.equal(await page.locator('#verifyCertificate').isChecked(), verify);
    const target = verify ? 'alternate_db' : 'other_db';
    await selectDatabase(page, target);
    await activate(page, 'open');
    await checkTarget(page, target);
    assert.equal(await tabs(page).count(), 1);
    assert.ok(await page.locator('#run').isEnabled());
    assert.equal(await page.locator('#tables [data-key]').count(), verify ? 1 : 500);
    assert.ok(await page.evaluate(verify => {
      const keys = [...document.querySelectorAll('#tables [data-key]')].map(row => row.dataset.key);
      const first = 'table:12:alternate_dbproducts0';
      const second = 'table:8:other_dbproducts0';
      return keys.includes(verify ? first : second) && !keys.includes(verify ? second : first);
    }, verify));
  });
}

for (const code of ['DB_PERMISSION', 'SCHEMA_LIMIT', 'SCHEMA_QUERY', 'INVALID_RESPONSE', 'UNKNOWN']) {
  test('TLS 목록 선택 뒤 스키마 실패 ' + code, async t => {
    const page = await tlsForm(t, true, false);
    await selectDatabase(page);
    await page.evaluate(code => { window.fixture.failure = { ok: false, code, stage: 'SCHEMA' }; }, code);
    await activate(page, 'open');
    await checkTarget(page);
    await assertFailure(page, 'open', code === 'UNKNOWN' ? unknownAdvice.replace('원인 미확인', '원인 미확인 (스키마 조회 단계)') : advice[code]);
    assert.equal(await tabs(page).count(), 0);
    assert.ok(await page.locator('#run').isDisabled());
    assert.equal(await page.locator('#profiles button').count(), 0);
  });
}

test('TLS 인증서 검증 실패 후 자동 평문 재시도 금지', async t => {
  const page = await tlsForm(t, true, true);
  await page.evaluate(() => { window.fixture.failure = { ok: false, code: 'TLS' }; });
  for (const action of ['testConnection', 'open']) {
    await activate(page, action);
    await assertFailure(page, action, advice.TLS);
    assert.ok(await page.locator('#tls').isChecked());
    assert.ok(await page.locator('#verifyCertificate').isChecked());
  }
  assert.ok(await page.evaluate(() => window.fixture.secure && window.calls.length === 2 &&
    window.calls[0].name === 'database.testConnection' && window.calls[1].name === 'database.connect'));
});

for (const field of ['tls', 'verifyCertificate']) {
  test('TLS 연결 후 옵션 변경은 재연결 필요 ' + field, async t => {
    const page = await tlsForm(t, true, false, false);
    await activate(page, 'open');
    assert.ok(await page.locator('#run').isEnabled());
    await activate(page, 'editSource');
    await activate(page, 'ssl');
    await activate(page, field);
    assert.ok(await page.evaluate(() => window.fixture.forgotten && window.calls.length === 1));
    assert.ok(await page.locator('#run').isDisabled());
  });
}

test('TLS 명시적 암호화 해제 시 CA 제외', async t => {
  const page = await tlsForm(t, false, true);
  assert.ok(await page.locator('#verifyCertificate').isDisabled());
  assert.ok(await page.evaluate(() => /암호화되지/.test(document.getElementById('tlsWarning').innerText)));
  await activate(page, 'testConnection');
  await activate(page, 'open');
  assert.ok(await page.evaluate(() => window.fixture.secure && window.calls.length === 2));
});

for (const verify of [false, true]) {
  test('TLS 검증 설정 저장 및 재생성 ' + verify, async t => {
    const store = sourceStore();
    const page = await storedPanel(t, store);
    await sourceForm(page, 'A');
    await activate(page, 'ssl');
    if (verify) await activate(page, 'verifyCertificate');
    await saveForm(page);
    const [source] = store.entries.values();
    assert.ok(store.safe && source?.tls === true && source.verifyCertificate === verify && !('ca' in source));
    await reopen(page, store);
    await chooseSource(page, 'A');
    assert.ok(await page.locator('#tls').isChecked());
    assert.equal(await page.locator('#verifyCertificate').isChecked(), verify);
    assert.ok(await page.evaluate(() => !document.getElementById('ca').value));
  });
}

test('TLS 구버전 검증 기본 유지와 비정상 설정 거부', async t => {
  const store = sourceStore();
  for (const [name, tls] of [['A', true], ['B', false], ['C', true]]) {
    const id = crypto.randomUUID();
    store.entries.set('database.source.v1.' + id, {
      id, name, tls, driver: 'mariadb', host: 'example.invalid', port: 3306, user: 'synthetic_user',
      readOnly: true, ...(name === 'C' ? { verifyCertificate: 'false' } : {})
    });
  }
  const page = await panel(t, 1200, 800, store);
  await ready(page);
  assert.equal(await page.locator('#tables [data-source]').count(), 2);
  await chooseSource(page, 'A');
  assert.ok(await page.locator('#tls').isChecked());
  assert.ok(await page.locator('#verifyCertificate').isChecked());
  await chooseSource(page, 'B', true);
  assert.equal(await page.locator('#tls').isChecked(), false);
  assert.ok(await page.locator('#verifyCertificate').isChecked());
  assert.equal(store.writes, 0);
  assert.equal((await calls(page)).length, 0);
});


// 실제 입력 장치를 사용하지 않는다. 포커스가 유지된 편집 요소에서만 기본 편집을 모의한다.
async function searchPanel(t, groups, extraSchema = false) {
  const page = await panel(t, 1200, 800);
  await page.evaluate(({ groups, extraSchema }) => {
    const request = window.orca.plugin.request;
    const rows = (groups ? Object.keys(groups) : ['table', 'procedure', 'function']).flatMap(kind => {
      const names = groups ? Array.from({ length: groups[kind] }, (_, i) => 'Attendance' + i) :
        ['Attendance', 'Attempt', 'Address', '출석', 'Other'];
      return names.map(name => ({ name: name + '_' + kind, key: kind + ':' + name, kind, schema: 'db', ddl: '' }));
    });
    if (extraSchema) rows.push(...rows.map(row => ({
      ...row, schema: 'db/procedure', key: row.key + '/other'
    })));
    window.orca.plugin.request = async (...args) => {
      const result = await request(...args);
      if (args[0] === 'database.connect') result.tables = rows;
      return result;
    };
    window.typeChar = key => {
      const field = document.activeElement;
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      if (field.dispatchEvent(event) && document.activeElement === field && field.setRangeText) {
        const options = { data: key, inputType: 'insertText', bubbles: true };
        if (field.dispatchEvent(new InputEvent('beforeinput', { ...options, cancelable: true }))) {
          field.setRangeText(key, field.selectionStart, field.selectionEnd, 'end');
          field.dispatchEvent(new InputEvent('input', options));
        }
      }
      document.activeElement.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true }));
    };
    window.matchesSearch = (text, caret = text.length) => {
      const search = document.getElementById('tableSearch');
      const actual = [...document.querySelectorAll('#tables [data-key]')].map(n => n.dataset.key).sort();
      const expected = rows.filter(r => ('db.' + r.name).toLowerCase().includes(text.toLowerCase())).map(r => r.key).sort();
      return document.activeElement === search && search.value === text && search.selectionStart === caret &&
        search.selectionEnd === caret && JSON.stringify(actual) === JSON.stringify(expected);
    };
  }, { groups, extraSchema });
  await openFixture(page);
  return page;
}

test('객체 검색 중 수동 접기와 검색어 편집 및 해제 후 유지', async t => {
  const page = await searchPanel(t, { procedure: 39, table: 5 });
  const toggle = kind => page.evaluate(kind => {
    document.querySelector('#tables [title^="' + kind + 's ("]').click();
  }, kind);
  const state = () => page.evaluate(() => {
    const tree = document.getElementById('tables');
    const group = kind => tree.querySelector('[title^="' + kind + 's ("]');
    const info = kind => {
      const node = group(kind);
      const path = node.querySelector('svg path').getAttribute('d');
      return [
        node.getAttribute('aria-expanded'),
        path === 'M6 4l4 4-4 4' ? 'right' : path === 'M4 6l4 4 4-4' ? 'down' : 'unknown',
        [...tree.querySelectorAll('[data-key^="' + kind + ':"]')].filter(row => row.checkVisibility() && row.offsetHeight).length
      ];
    };
    const a = group('procedure').getBoundingClientRect(), b = group('table').getBoundingClientRect();
    return {
      procedure: info('procedure'), table: info('table'), gap: Math.round(b.top - a.bottom),
      matches: document.getElementById('tableSearch').value === 'attendance',
      counts: group('procedure').title === 'procedures (39)' && group('table').title === 'tables (5)'
    };
  });
  await page.evaluate(() => {
    document.getElementById('tableSearch').focus();
    for (const key of 'attendance') window.typeChar(key);
  });
  const expanded = await state();
  assert.ok(expanded.counts && expanded.matches && expanded.gap > 0);
  assert.deepEqual(expanded.procedure, ['true', 'down', 39]);
  assert.deepEqual(expanded.table, ['true', 'down', 5]);
  await toggle('procedure');
  const collapsed = await state();
  assert.deepEqual(collapsed, { ...expanded, procedure: ['false', 'right', 0], gap: 0 });
  assert.ok(await page.evaluate(() => {
    const tree = document.getElementById('tables');
    const box = tree.getBoundingClientRect();
    return [...tree.querySelectorAll('[data-key^="table:"]')].every(row => {
      const rect = row.getBoundingClientRect();
      return rect.top >= box.top && rect.bottom <= box.bottom;
    });
  }));
  await page.evaluate(() => document.getElementById('tableSearch').dispatchEvent(new Event('input')));
  assert.deepEqual(await state(), collapsed);
  await page.evaluate(() => {
    const field = document.getElementById('tableSearch');
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
    window.typeChar('x');
  });
  assert.equal(await page.locator('#tables [data-key], #tables [title^="procedures ("]').count(), 0);
  await page.evaluate(() => {
    const field = document.activeElement;
    field.setRangeText('', field.selectionStart - 1, field.selectionStart, 'start');
    field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
  });
  assert.deepEqual(await state(), collapsed);
  await editSetting(page, 'kind', 'table');
  assert.equal(await page.locator('#tables [title^="procedures ("]').count(), 0);
  assert.equal(await page.locator('#tables [data-key^="table:"]').count(), 5);
  await editSetting(page, 'kind', '');
  assert.deepEqual(await state(), collapsed);
  await editSetting(page, 'tableSearch', 'Attendance');
  assert.deepEqual(await state(), { ...collapsed, matches: false });
  await editSetting(page, 'tableSearch', 'attendance');
  await toggle('procedure');
  assert.deepEqual(await state(), expanded);
  await toggle('table');
  const tablesClosed = { ...expanded, table: ['false', 'right', 0] };
  assert.deepEqual(await state(), tablesClosed);
  await editSetting(page, 'tableSearch', 'attend');
  assert.deepEqual(await state(), { ...tablesClosed, matches: false });
  await editSetting(page, 'tableSearch', '');
  assert.deepEqual(await state(), { ...tablesClosed, matches: false });
  await toggle('table');
  assert.deepEqual(await state(), { ...expanded, matches: false });
  await toggle('procedure');
  await page.evaluate(() => document.getElementById('tableSearch').focus());
  let text = '';
  for (const key of 'attendance') {
    text += key;
    assert.ok(await page.evaluate(({ key, text }) => {
      window.typeChar(key);
      const field = document.getElementById('tableSearch');
      return document.activeElement === field && field.value === text && field.selectionStart === text.length;
    }, { key, text }));
    assert.deepEqual(await state(), { ...collapsed, matches: text === 'attendance' });
  }
  await editSetting(page, 'tableSearch', '');
  assert.deepEqual(await state(), { ...collapsed, matches: false });
  await editSetting(page, 'tableSearch', 'attendance');
  assert.deepEqual(await state(), collapsed);
  await toggle('procedure');
  assert.deepEqual(await state(), expanded);
});

test('객체 검색 소스와 스키마별 수동 접기 격리', async t => {
  // 구분자를 포함한 스키마 이름이 첫 스키마의 프로시저 그룹과 겹치지 않아야 한다.
  const page = await searchPanel(t, { procedure: 2, table: 1 }, true);
  const branches = () => page.evaluate(() => [...document.querySelectorAll('#tables [title^="procedures ("]')]
    .map(node => node.getAttribute('aria-expanded') === 'true'));
  const toggle = selector => page.evaluate(selector => document.querySelector(selector).click(), selector);
  await toggle('#tables [title^="procedures ("]');
  await editSetting(page, 'tableSearch', 'attendance');
  assert.deepEqual(await branches(), [false, true]);
  assert.equal(await page.locator('#tables [data-key$="/other"]').count(), 3);
  await toggle('#tables [title="db"]');
  await editSetting(page, 'tableSearch', '');
  assert.deepEqual(await branches(), [true]);
  await toggle('#tables [title="db"]');
  assert.deepEqual(await branches(), [false, true]);
  await toggle('#tables [data-source]:not([data-key])');
  await editSetting(page, 'tableSearch', 'attendance');
  assert.deepEqual(await branches(), []);
  await toggle('#tables [data-source]:not([data-key])');
  assert.deepEqual(await branches(), [false, true]);
  await openFixture(page, fixturePath + '.other');
  await page.waitForFunction(() => document.querySelectorAll('#tabs [data-tab]').length === 2);
  assert.deepEqual(await branches(), [true, true]);
  await toggle('#tabs [data-tab]');
  await activate(page, 'reconnect');
  await page.waitForFunction(() => !document.getElementById('run').disabled);
  assert.deepEqual(await branches(), [false, true]);
});

for (const start of ['search', 'table', 'procedure', 'function']) {
  test('객체 검색 Attendance 연속 입력 ' + start, async t => {
    const page = await searchPanel(t);
    const result = await page.evaluate(async start => {
      const selector = start === 'search' ? '#tableSearch' : '#tables [data-key="' + start + ':Attendance"]';
      document.querySelector(selector).focus();
      let text = '';
      for (const key of 'Attendance') {
        window.typeChar(key);
        text += key;
        await new Promise(requestAnimationFrame);
        if (!window.matchesSearch(text)) return text.length;
      }
      return 0;
    }, start);
    assert.equal(result, 0, '처음 불일치한 문자 위치');
  });
}

test('읽기 전용 스위치 시작선과 조작', async t => {
  const page = await mariaPanel(t);
  const [driverDelta, hostDelta] = await page.evaluate(() => {
    const left = id => document.getElementById(id).getBoundingClientRect().left;
    return ['engine', 'host'].map(id => left('readOnly') - left(id));
  });
  console.log({ driverDelta, hostDelta });
  assert.ok(Math.abs(driverDelta) <= 1 && Math.abs(hostDelta) <= 1);
  const control = page.getByRole('switch', { name: '읽기 전용' });
  assert.ok(await control.isVisible());
  assert.ok(await page.evaluate(() => {
    const input = document.getElementById('readOnly');
    input.focus();
    return document.activeElement === input && input.checked && input.tabIndex === 0 &&
      input.type === 'checkbox' && input.offsetWidth < 60 && parseFloat(getComputedStyle(input).outlineWidth) > 0;
  }));
  const appearance = () => control.evaluate(node => [
    getComputedStyle(node).backgroundColor, getComputedStyle(node, '::before').transform
  ]);
  const initial = await appearance();
  await activate(page, 'readOnly');
  assert.equal(await control.isChecked(), false);
  assert.notDeepEqual(await appearance(), initial);
});


test('객체 검색 중간 글자 수정과 지우기 및 한글 조합', async t => {
  const page = await searchPanel(t);
  const checks = await page.evaluate(async () => {
    const field = document.getElementById('tableSearch');
    field.focus();
    for (const char of 'Attndance') window.typeChar(char);
    field.setSelectionRange(3, 3);
    window.typeChar('e');
    await new Promise(requestAnimationFrame);
    const inserted = window.matchesSearch('Attendance', 4);
    field.setSelectionRange(3, 4);
    field.setRangeText('', 3, 4, 'start');
    field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
    await new Promise(requestAnimationFrame);
    const deleted = window.matchesSearch('Attndance', 3);
    field.select();
    field.setRangeText('', field.selectionStart, field.selectionEnd, 'start');
    field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
    await new Promise(requestAnimationFrame);
    const cleared = window.matchesSearch('');
    let composing = true;
    for (const parts of [['ㅊ', '추', '출'], ['ㅅ', '서', '석']]) {
      const start = field.selectionStart;
      field.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      for (const data of parts) {
        field.setRangeText(data, start, field.selectionEnd, 'end');
        field.dispatchEvent(new InputEvent('input', { data, bubbles: true, isComposing: true, inputType: 'insertCompositionText' }));
        await new Promise(requestAnimationFrame);
        composing &&= document.activeElement === field && field.selectionStart === start + 1;
      }
      field.dispatchEvent(new CompositionEvent('compositionend', { data: parts.at(-1), bubbles: true }));
      await new Promise(requestAnimationFrame);
    }
    return { inserted, deleted, cleared, composing, finished: window.matchesSearch('출석') };
  });
  assert.ok(Object.values(checks).every(Boolean));
});

test('객체 검색 SQL 및 다른 폼 입력 격리', async t => {
  const page = await searchPanel(t);
  assert.ok(await page.evaluate(() => {
    const sql = document.getElementById('sql');
    sql.focus();
    sql.setSelectionRange(sql.value.length, sql.value.length);
    for (const key of 'Attendance') window.typeChar(key);
    return document.activeElement === sql && sql.value.endsWith('Attendance') &&
      !document.getElementById('tableSearch').value;
  }));
  await page.evaluate(() => window.newSource());
  assert.ok(await page.evaluate(() => {
    const name = document.getElementById('sourceName');
    name.focus();
    for (const key of 'Attendance') window.typeChar(key);
    return document.activeElement === name && name.value === 'Attendance' &&
      !document.getElementById('tableSearch').value;
  }));
});


// 비밀번호 원문 대신 합성 값의 세대와 결합 대상만 메모리에서 비교한다.
function credentialTarget({ sourceId, remote, readOnly, credentialCaHash }) {
  const hash = remote.ca && remote.tls && remote.verifyCertificate !== false ?
    createHash('sha256').update(remote.ca.trim()).digest('hex') : credentialCaHash;
  return JSON.stringify([sourceId, remote.engine, remote.host, remote.port, remote.user,
    remote.database, remote.tls, remote.verifyCertificate ?? true, hash, readOnly]);
}

function remember(store, credentialRef, entry) {
  const [sourceId, engine, host, port, user, database, tls, verifyCertificate, ca, readOnly] = JSON.parse(entry.target);
  const remote = { engine, host, port, user, database, tls, verifyCertificate };
  const binding = createHash('sha256').update(credentialBindingText({ sourceId, credentialRef },
    remote, readOnly, ca ?? undefined), 'utf8').digest('hex');
  store.vault.set(credentialRef, { ...entry, binding });
}

function checkTracking(store, sourceId) {
  const old = store.entries.get('database.source.v1.' + sourceId);
  if (!old?.credentialRef) return;
  const record = store.retired.get(retiredKey({ sourceId, credentialRef: old.credentialRef }));
  store.safe &&= validRetired(record) && record.binding === store.vault.get(old.credentialRef)?.binding;
}

function credentialStore() {
  const store = sourceStore();
  const vault = new Map();
  store.events = [];
  store.vault = vault;
  store.used = [];
  store.noMaskSent = true;
  store.rpc = (op, input) => {
    store.events.push(op);
    store.noMaskSent &&= !JSON.stringify(input).includes('●');
    const { sourceId, credentialRef, remote, readOnly } = input;
    const entry = vault.get(credentialRef);
    const failure = { ok: false, code: 'CREDENTIAL_STORAGE' };
    if (store.reject === op) return store.failureCode ? { ok: false, code: store.failureCode } : failure;
    if (op === 'removeUnusedCredential') {
      store.safe &&= validRetired(input) && store.retired.get(retiredKey(input))?.binding === input.binding &&
        ![...store.entries.values()].some(row => row.credentialRef === credentialRef);
      if (store.unusedFailure === 'lost') throw Error();
      if (store.unusedFailure) return { ok: false, code: store.unusedFailure };
      if (!entry) return { ok: false, code: 'CREDENTIAL_NOT_FOUND' };
      if (!store.safe || entry.id !== sourceId || entry.binding !== input.binding)
        return { ok: false, code: 'CREDENTIAL_INVALID' };
      vault.delete(credentialRef);
      return { ok: true };
    }
    if (op === 'removeCredential') {
      if (!entry || entry.id !== sourceId) return { ok: false, code: 'CREDENTIAL_NOT_FOUND' };
      vault.delete(credentialRef);
      return { ok: true };
    }
    if (op === 'disconnect' || op === 'cancel' || op === 'forgetTemporary') return null;
    if (!remote) return failure;
    const target = credentialTarget(input);
    if (op === 'saveCredential') {
      checkTracking(store, sourceId);
      const generation = ['PASSWORD_MARKER', 'PASSWORD_MARKER_2'].indexOf(remote.password) + 1;
      if (!generation || !sourceId) return failure;
      const ref = crypto.randomUUID();
      remember(store, ref, { id: sourceId, target, generation });
      return { ok: true, credentialRef: ref };
    }
    if (op !== 'testConnection' && op !== 'connect') return failure;
    const valid = entry?.target === target && remote.password === '';
    store.used.push(valid ? entry.generation : credentialRef || remote.password ? -1 : 0);
    if (credentialRef && !valid) return { ok: false, code: 'CREDENTIAL_INVALID' };
    return op === 'testConnection' ? { ok: true, databases: [] } :
      { id: 'mock-secure', label: 'MariaDB', demo: false, tables: [],
        ...(input.temporary ? { temporaryHandle: crypto.randomUUID() } : {}) };
  };
  return store;
}

async function editSetting(page, id, value) {
  await page.evaluate(([id, value]) => {
    const field = document.getElementById(id);
    field.value = value;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
  }, [id, value]);
}

async function credentialPage(t, ca = false) {
  const store = credentialStore();
  const page = await storedPanel(t, store);
  await sourceForm(page, 'A');
  if (ca) await activate(page, 'verifyCertificate');
  await editSetting(page, 'password', 'PASSWORD_MARKER');
  assert.equal(store.events.length, 0);
  await saveForm(page);
  assert.deepEqual(store.events, ['saveCredential', 'set']);
  const [row] = store.entries.values();
  assert.ok(store.safe && store.vault.get(row?.credentialRef)?.id === row?.id);
  await reopen(page, store);
  await chooseSource(page, 'A');
  assert.deepEqual(store.events, ['saveCredential', 'set']);
  assert.ok(await page.evaluate(() => !document.getElementById('password').value &&
    !/PASSWORD_MARKER|KEY_MARKER|SECRET_MARKER/.test(document.body.textContent + document.getElementById('url').value)));
  return { page, store };
}

for (const mode of ['누락', '무효']) test('한시 재인증 최초 로그인 핸들 ' + mode + '은 활성화 금지', async t => {
  const store = credentialStore();
  const page = await storedPanel(t, store);
  const rpc = store.rpc;
  let requested = false;
  store.rpc = (op, input) => {
    if (op === 'connect') requested = !!input.temporary && !input.temporary.handle;
    if (op === 'forgetTemporary') { store.events.push(op); return null; }
    const result = rpc(op, input);
    if (op === 'connect') delete result.temporaryHandle;
    if (op === 'connect' && mode === '무효') result.temporaryHandle = crypto.randomUUID().replace(/^(.{14})4/, (_, prefix) => prefix + '3');
    return result;
  };
  await sourceForm(page, 'A');
  await editSetting(page, 'password', 'PASSWORD_MARKER');
  await saveForm(page, 'open');
  assert.ok(requested);
  assert.equal(await tabs(page).count(), 0);
  assert.ok(await page.locator('#run').isDisabled());
  assert.deepEqual(store.events, ['connect', 'forgetTemporary']);
});

async function loginPair(t, saved, changePolicy = false) {
  const store = credentialStore();
  const page = await storedPanel(t, store);
  const rpc = store.rpc;
  // 모의 워커는 대상과 세대, 최신 핸들만 대조한다. 실제 재인증과 만료 시계는 BE 검사 범위다.
  const temporary = new Map(), issued = new Set();
  let documentId;
  const uuid = value => typeof value === 'string' && /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(value);
  page.on('console', message => {
    if ([...issued].some(handle => message.text().includes(handle))) store.safe = false;
  });
  function reauthenticate(input) {
    const { remote, temporary: ticket } = input;
    const { documentId: doc, sourceId, generation, confirmed, handle } = ticket ?? {};
    documentId ??= doc;
    const previous = temporary.get(sourceId);
    const target = JSON.stringify([remote.engine, remote.host, remote.port, remote.user, remote.database,
      remote.tls, remote.verifyCertificate, remote.ca, input.readOnly]);
    const valid = uuid(doc) && doc === documentId && uuid(sourceId) && confirmed === true &&
      !input.credentialRef && !input.sourceId && (previous ?
        handle === previous.handle && generation === previous.generation && previous.target === target && remote.password === '' :
        generation === 1 && !('handle' in ticket) && remote.password === (remote.database === 'A' ? 'PASSWORD_MARKER' : 'PASSWORD_MARKER_2'));
    store.safe &&= valid;
    if (!valid) return { ok: false, code: previous?.handle === handle ? 'CREDENTIAL_INVALID' : 'CREDENTIAL_NOT_FOUND' };
    if (store.replay) return { temporaryHandle: store.replay === '이전' ? handle :
      [...temporary.values()].find(entry => entry.handle !== handle).handle };
    if (store.denied) {
      temporary.delete(sourceId);
      return { ok: false, code: store.denied };
    }
    const next = crypto.randomUUID();
    issued.add(next);
    temporary.set(sourceId, { handle: next, generation, target });
    return { temporaryHandle: next };
  }
  let serial = 0;
  store.rpc = (op, input) => {
    if (op === 'query') {
      store.events.push(op);
      store.safe &&= input.connectionId === String(serial) && input.sql === 'SELECT ' + serial;
      return { columns: ['id'], rows: [['result-' + serial]], elapsedMs: 1, readOnly: true, changed: 0, truncated: false };
    }
    if (op === 'isCurrent') {
      store.events.push(op);
      return input.connectionId === String(serial);
    }
    if (op === 'persistCredential') {
      // 영구 저장소 거부 후에도 유효한 한시 핸들만으로 전환해야 한다.
      store.events.push(op);
      store.safe &&= !saved && input.handle === temporary.get(input.sourceId)?.handle && !('password' in input);
      return { ok: false, code: 'CREDENTIAL_STORAGE' };
    }
    if (op !== 'connect' || saved) store.safe &&= !('temporary' in input);
    if (op === 'connect') {
      const scope = input.source ?? input.temporary;
      documentId ??= scope?.documentId;
      store.safe &&= uuid(documentId) && scope?.documentId === documentId && uuid(scope.sourceId) &&
        (saved ? scope.sourceId === input.sourceId : scope.sourceId === input.temporary?.sourceId);
    }
    if (op === 'disconnect') temporary.clear();
    if (op === 'forgetTemporary') {
      store.events.push(op);
      store.safe &&= input.documentId === documentId && temporary.has(input.sourceId);
      temporary.delete(input.sourceId);
      return null;
    }
    const result = rpc(op, input);
    if (op !== 'connect' || result.ok === false) return result;
    const ticket = saved ? {} : reauthenticate(input);
    if (ticket.ok === false) return ticket;
    return { ...result, ...ticket, id: String(++serial), tables: [
      { kind: 'procedure', name: 'Attendance', schema: 'db', ddl: '' },
      { kind: 'table', name: 'Attendance' + input.remote.database, schema: 'db', ddl: '' }
    ] };
  };
  const ids = [];
  const root = (i, arrow = false) => page.evaluate(({ id, arrow }) => {
    const row = document.querySelector('#tables [data-source="' + id + '"]:not([data-key])');
    (arrow ? row.querySelector('svg path') : row).dispatchEvent(new MouseEvent('click', { bubbles: true }));
  }, { id: ids[i], arrow });
  for (const [i, name] of ['A', 'B'].entries()) {
    await sourceForm(page, name);
    await editSetting(page, 'database', name);
    if (changePolicy && !i) await activate(page, 'tls');
    if (changePolicy && i) {
      await activate(page, 'readOnly');
      await activate(page, 'verifyCertificate');
      await editSetting(page, 'ca', 'KEY_MARKER');
    }
    await editSetting(page, 'password', i ? 'PASSWORD_MARKER_2' : 'PASSWORD_MARKER');
    if (saved) await saveForm(page);
    await saveForm(page, 'open');
    await page.waitForFunction(n => document.querySelectorAll('#tabs [data-source]').length === n, i + 1);
    ids.push(await page.evaluate(() => document.querySelector('#tables .is-active[data-source]').dataset.source));
    await editSetting(page, 'sql', 'SELECT ' + (i + 1));
    await saveForm(page, 'run');
    await editSetting(page, 'sql', 'SELECT ' + (i + 10));
    await root(i);
  }
  assert.ok(await page.evaluate(() => !document.getElementById('tableSearch').value &&
    document.querySelectorAll('#tables [aria-expanded="false"]').length === 2));
  assert.ok(ids[0] && ids[1] && ids[0] !== ids[1]);
  assert.equal(store.events.filter(op => op === 'connect').length, 2);
  assert.equal(store.events.filter(op => op === 'query').length, 2);
  assert.equal(store.events.filter(op => op === 'persistCredential').length, saved ? 0 : 2);
  assert.ok(!store.events.some(op => ['disconnect', 'prepareWrite', 'commitWrite'].includes(op)));
  store.events.length = 0;
  store.used.length = 0;
  if (!saved) assert.ok(ids.every(id => temporary.has(id)));
  return { page, store, ids, root, issued, temporary };
}

for (const saved of [false, true]) {
  test('소스 왕복 빈 검색에서 두 로그인 재사용 ' + (saved ? '명시 저장' : '미저장'), async t => {
    const { page, store, ids, root, issued } = await loginPair(t, saved);
    for (const i of [0, 1, 0, 1]) {
      await root(i, !!i);
      await ready(page);
      assert.ok(await page.evaluate(({ id, i }) => {
        const row = document.querySelector('#tables [data-source="' + id + '"]:not([data-key])');
        const objects = document.querySelectorAll('#tables [data-key]');
        return row.getAttribute('aria-expanded') === 'true' && row.classList.contains('is-active') &&
          objects.length === 2 && [...objects].every(item => item.dataset.source === id) &&
          [...objects].some(item => item.title === 'Attendance' + (i ? 'B' : 'A')) &&
          document.querySelector('#tabs [aria-selected=true]').dataset.source === id &&
          document.getElementById('sql').value === 'SELECT ' + (i + 10) &&
          document.getElementById('grid').textContent.includes('result-' + (i + 1)) &&
          !document.getElementById('grid').textContent.includes('result-' + (2 - i)) &&
          !document.getElementById('tableSearch').value && !document.getElementById('password').value &&
          !document.getElementById('sources').open && !document.getElementById('run').disabled;
      }, { id: ids[i], i }));
      assert.equal(await tabs(page).count(), 2);
      const count = store.events.length;
      await root(i, !i);
      assert.equal(await page.locator('#tables [data-key]').count(), 0);
      assert.equal(store.events.length, count);
    }
    assert.ok(!store.events.some(op => ['disconnect', 'query', 'prepareWrite', 'commitWrite', 'saveCredential', 'persistCredential', 'set'].includes(op)));
    if (saved) assert.deepEqual(store.used, [1, 2, 1, 2]);
    else {
      assert.equal(issued.size, 6);
      assert.ok(await page.evaluate(handles => handles.every(handle => !document.body.innerHTML.includes(handle) &&
        ![...document.querySelectorAll('input,textarea')].some(node => node.value.includes(handle))), [...issued]));
    }
    assert.ok(store.safe && store.noMaskSent && store.entries.size === (saved ? 2 : 0) &&
      store.vault.size === store.entries.size);
    await assertPrivate(page);
  });
}

for (const replay of ['이전', '타 소스']) test('한시 재인증 핸들 중복 차단 ' + replay, async t => {
  const { page, store, root, ids } = await loginPair(t, false);
  store.replay = replay;
  await root(0);
  await ready(page);
  assert.deepEqual(store.events, ['connect', 'forgetTemporary', 'isCurrent']);
  assert.ok(await page.evaluate(id => document.getElementById('run').disabled &&
    document.querySelector('#tabs [aria-selected=true]').dataset.source === id, ids[1]));
  await assertPrivate(page);
});

for (const reason of ['CREDENTIAL_NOT_FOUND', 'CREDENTIAL_INVALID', 'AUTH_DENIED']) {
  test('한시 재인증 거부 뒤 원본 유지와 재전송 차단 ' + reason, async t => {
    const { page, store, ids, root } = await loginPair(t, false);
    await root(1);
    store.denied = reason;
    await root(0);
    await ready(page);
    assert.ok(await page.evaluate(id =>
      document.querySelector('#tabs [aria-selected=true]').dataset.source === id &&
      document.getElementById('sql').value === 'SELECT 11' &&
      document.getElementById('grid').textContent.includes('result-2') &&
      !document.getElementById('run').disabled &&
      document.querySelectorAll('#tables [data-source="' + id + '"][data-key]').length === 2 &&
      document.getElementById('status').dataset.error === 'true', ids[1]));
    await root(0, true);
    await ready(page);
    assert.equal(store.events.filter(op => op === 'connect').length, 1);
    assert.ok(store.safe && !store.events.some(op => ['disconnect', 'query', 'saveCredential', 'set'].includes(op)));
    await assertPrivate(page);
  });
}

test('소스 범위 SQLite 연결은 문서와 소스만 지정하고 재인증 제외', async t => {
  const store = credentialStore();
  let scope;
  store.rpc = (op, input) => {
    store.events.push(op);
    store.safe &&= !('temporary' in input) && !('credentialRef' in input) && !('remote' in input);
    if (op === 'testConnection') return { ok: true };
    if (op === 'connect') {
      scope = input.source;
      return { id: crypto.randomUUID(), label: 'SQLite', demo: false, tables: [] };
    }
    return null;
  };
  const page = await storedPanel(t, store);
  await sourceForm(page, 'A', true);
  await saveForm(page, 'testConnection');
  await saveForm(page, 'open');
  assert.ok(store.safe && scope?.documentId && scope.sourceId !== scope.documentId &&
    scope.sourceId === await page.locator('#tabs [aria-selected=true]').getAttribute('data-source'));
  assert.deepEqual(store.events, ['testConnection', 'connect', 'set']);
  assert.ok(store.safe && store.entries.size === 1 && store.vault.size === 0);
});

test('한시 재인증 후보 정책 차이와 한도 거부 뒤 유효 원본만 실행', async t => {
  const { page, store, root, ids } = await loginPair(t, false, true);
  await root(1);
  store.denied = 'CREDENTIAL_STORAGE';
  await root(0);
  await ready(page);
  assert.deepEqual(store.events, ['connect', 'isCurrent']);
  assert.ok(await page.evaluate(id => document.querySelector('#tabs [aria-selected=true]').dataset.source === id &&
    document.getElementById('write').disabled && !document.getElementById('run').disabled &&
    document.querySelectorAll('#tables [data-source="' + id + '"][data-key]').length === 2, ids[1]));
  await editSetting(page, 'sql', 'SELECT 2');
  await saveForm(page, 'run');
  assert.deepEqual(store.events, ['connect', 'isCurrent', 'query']);
  assert.ok(store.safe);
  await assertPrivate(page);
});

test('한시 재인증 반대 방향 후보의 권한 TLS CA 차이와 인증 거부', async t => {
  const { page, store, root, ids } = await loginPair(t, false, true);
  await root(0);
  await ready(page);
  await activate(page, 'write');
  store.denied = 'AUTH_DENIED';
  await root(1, true);
  await ready(page);
  assert.deepEqual(store.events, ['connect', 'connect', 'isCurrent']);
  assert.ok(store.safe && await page.evaluate(id =>
    document.querySelector('#tabs [aria-selected=true]').dataset.source === id &&
    !document.getElementById('write').disabled && !document.getElementById('write').checked &&
    !document.getElementById('run').disabled && document.getElementById('sql').value === 'SELECT 10' &&
    document.querySelectorAll('#tables [data-source="' + id + '"][data-key]').length === 2, ids[0]));
  await assertPrivate(page);
});

test('한시 재인증 첫 로그인 취소 후 지연 성공의 후보 폐기', async t => {
  const store = credentialStore();
  const page = await storedPanel(t, store);
  const rpc = store.rpc;
  const pending = Promise.withResolvers();
  let candidate;
  store.rpc = async (op, input) => {
    if (op === 'testConnection') store.safe &&= !('temporary' in input);
    if (op === 'connect') {
      candidate = input.temporary;
      const result = rpc(op, input);
      await pending.promise;
      return result;
    }
    if (op === 'forgetTemporary') store.safe &&= !!candidate &&
      input.documentId === candidate.documentId && input.sourceId === candidate.sourceId;
    return rpc(op, input);
  };
  await sourceForm(page, 'A');
  await editSetting(page, 'password', 'PASSWORD_MARKER');
  await saveForm(page, 'testConnection');
  assert.ok(!candidate);
  await activate(page, 'open');
  await page.waitForFunction(() => !document.getElementById('stopTest').hidden);
  await activate(page, 'closeSources');
  pending.resolve();
  await ready(page);
  assert.deepEqual(store.events, ['testConnection', 'connect', 'cancel', 'forgetTemporary']);
  assert.equal(await tabs(page).count(), 0);
  assert.ok(store.safe && !store.entries.size && !store.vault.size);
  await assertPrivate(page);
});

test('한시 재인증 비활성 30분 경과 뒤 클릭은 원본만 유지', async t => {
  const { page, store, root, ids } = await loginPair(t, false);
  await page.evaluate(() => {
    const now = Date.now();
    Date.now = () => now + 30 * 60_000;
  });
  await root(0);
  await ready(page);
  assert.deepEqual(store.events, ['forgetTemporary']);
  assert.ok(store.safe && await page.evaluate(id =>
    document.querySelector('#tabs [aria-selected=true]').dataset.source === id &&
    !document.getElementById('run').disabled && document.getElementById('status').dataset.error === 'true', ids[1]));
});

test('한시 재인증 명시 해제 뒤 양쪽 모두 재사용 금지', async t => {
  const { page, store, root } = await loginPair(t, false);
  await saveForm(page, 'disconnect');
  for (const i of [0, 1]) {
    await root(i);
    await ready(page);
    assert.ok(await page.evaluate(() => document.getElementById('run').disabled &&
      !document.querySelector('#tables [data-key]') && document.getElementById('status').dataset.error === 'true'));
  }
  assert.deepEqual(store.events, ['disconnect']);
  await assertPrivate(page);
});

for (const action of ['apply', 'removeProfile']) {
  test('한시 재인증 비활성 소스 폐기 ' + action, async t => {
    const { page, store, ids, temporary } = await loginPair(t, false);
    await chooseSource(page, 'A');
    if (action === 'apply') await editSetting(page, 'host', 'changed.invalid');
    await saveForm(page, action);
    assert.ok(store.safe && !temporary.has(ids[0]) && temporary.has(ids[1]));
    assert.deepEqual(store.events, ['forgetTemporary']);
    await assertPrivate(page);
  });
}

// 각 연결에 다른 ID를 부여하고 호출 순서와 일치 여부만 검사한다.
async function switchPanel(t, missing = '') {
  const { page, store } = await credentialPage(t);
  await activate(page, 'duplicateProfile');
  await rename(page, 'B');
  await editSetting(page, 'database', 'second');
  await activate(page, 'readOnly');
  if (missing === 'ca') {
    await activate(page, 'verifyCertificate');
    await editSetting(page, 'ca', crypto.randomUUID());
  }
  if (missing !== 'password') await editSetting(page, 'password', 'PASSWORD_MARKER_2');
  await saveForm(page);
  await reopen(page, store);
  const [a, b] = store.entries.values();
  assert.ok(a && b && !a.readOnly && b.readOnly && a.credentialRef !== b.credentialRef);
  const rpc = store.rpc;
  let serial = 0;
  store.rpc = async (op, input) => {
    if (op === 'isCurrent') {
      store.events.push(op);
      if (store.current === 'error') throw new Error();
      return input.connectionId === '1' && store.current !== false;
    }
    if (op === 'forgetTemporary') {
      store.events.push(op);
      store.safe &&= input.documentId === store.documentId && input.sourceId === b.id;
      return null;
    }
    if (op === 'prepareWrite') {
      store.events.push(op);
      return { token: crypto.randomUUID(), sql: input.sql, label: 'SQL', expiresAt: Date.now() + 10000 };
    }
    const response = rpc(op, input);
    if (store.delay === op) {
      store.delay = null;
      store.started.resolve();
      await store.release.promise;
    }
    if (op === 'disconnect' && store.failStop) throw new Error();
    if (op !== 'connect' || response?.ok === false) return response;
    store.documentId ??= input.source?.documentId;
    if (!store.documentId || input.source?.documentId !== store.documentId ||
        input.source.sourceId !== input.sourceId || 'temporary' in input) return { ok: false, code: 'CREDENTIAL_INVALID' };
    return { ...response, id: String(++serial), tables: ['procedure', 'table'].map(kind =>
      ({ kind, name: 'Attendance', key: kind, schema: 'db', ddl: '' })) };
  };
  const root = (row, arrow = false, twice = false) => page.evaluate(({ id, arrow, twice }) => {
    const node = document.querySelector('#tables [data-source="' + id + '"]:not([data-key])');
    const target = arrow ? node.querySelector('svg path') : node;
    for (let i = 0; i < (twice ? 2 : 1); i++) target.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  }, { id: row.id, arrow, twice });
  const pause = op => {
    store.delay = op;
    store.started = Promise.withResolvers();
    store.release = Promise.withResolvers();
    t.after(() => store.release.resolve());
    return () => Promise.race([store.started.promise, new Promise((_, reject) =>
      setTimeout(() => reject(new Error('요청 대기 시간 초과')), 2500).unref())]);
  };
  await chooseSource(page, 'A');
  await saveForm(page, 'open');
  assert.deepEqual(store.used, [1]);
  await editSetting(page, 'sql', 'SELECT 41;');
  await editSetting(page, 'tableSearch', 'att');
  await page.evaluate(() => document.querySelector('#tables [title^="procedures ("]').click());
  await root(a);
  assert.ok(await page.evaluate(() => !document.querySelector('#tables [data-key]') &&
    !document.getElementById('write').disabled && !document.getElementById('sources').open));
  store.events.length = 0;
  return { page, store, a, b, root, pause };
}

for (const arrow of [false, true]) {
  test('소스 전환 선해제 금지와 중복 차단 ' + (arrow ? '화살표' : '행'), async t => {
    const { page, store, a, b, root, pause } = await switchPanel(t);
    const started = pause('connect');
    await root(b, arrow, true);
    await started();
    await root(a);
    await root(b);
    assert.deepEqual(store.events, ['connect']);
    store.release.resolve();
    await ready(page);
    assert.deepEqual(store.events, ['connect']);
    assert.deepEqual(store.used, [1, 2]);
    assert.ok(await page.evaluate(id => {
      const row = document.querySelector('#tables [data-source="' + id + '"]:not([data-key])');
      return row.getAttribute('aria-expanded') === 'true' && !document.getElementById('sources').open &&
        document.getElementById('tableSearch').value === 'att' && document.getElementById('write').disabled &&
        document.querySelectorAll('#tables [data-source="' + id + '"][data-key]').length === 2;
    }, b.id));
    await root(b, true);
    assert.equal(await page.locator('#tables [data-key]').count(), 0);
    await root(b);
    assert.equal(await page.locator('#tables [data-key]').count(), 2);
    await page.evaluate(id => document.querySelector('#tabs [data-source="' + id + '"]').click(), a.id);
    assert.ok(await editor(page).inputValue() === 'SELECT 41;');
    await activate(page, 'run');
    assert.deepEqual(store.events, ['connect']);
    await saveForm(page, 'reconnect');
    assert.deepEqual(store.events, ['connect', 'connect']);
    assert.deepEqual(store.used, [1, 2, 1]);
    assert.ok(await page.evaluate(() => !document.getElementById('sources').open &&
      document.getElementById('sql').value === 'SELECT 41;' && !document.getElementById('write').disabled &&
      document.querySelector('#tables [title^="procedures ("]').getAttribute('aria-expanded') === 'false' &&
      document.querySelectorAll('#tables [data-key]').length === 1));
  });
}

for (const mode of ['password', 'ca', 'connect', 'disconnect']) {
  test('소스 전환 실패 차단 ' + mode, async t => {
    const { page, store, b, root } = await switchPanel(t, mode);
    if (mode === 'connect') { store.reject = mode; store.failureCode = 'AUTH_DENIED'; }
    store.failStop = mode === 'disconnect';
    if (store.failStop) await activate(page, 'disconnect');
    else await root(b);
    await page.waitForFunction(() => document.getElementById('status').dataset.error === 'true' ||
      document.getElementById('status').textContent.includes('다시 여세요'));
    assert.ok(await page.evaluate(() => !document.getElementById('sources').open));
    assert.equal(store.events.filter(op => op === 'connect').length, Number(mode === 'connect'));
    assert.equal(await tabs(page).count(), 1);
    if (mode !== 'disconnect') {
      assert.ok(!store.events.includes('disconnect'));
      assert.ok(await page.locator('#run').isEnabled());
    }
    if (mode === 'disconnect') {
      await root(b);
      await activate(page, 'run');
      assert.deepEqual(store.events, ['disconnect']);
    } else {
      assert.ok(await page.evaluate(() => document.getElementById('status').textContent.includes('데이터 소스 관리')));
      await activate(page, 'editSource');
      assert.ok(await page.evaluate(id => document.getElementById('sources').open &&
        document.querySelector('#profiles .is-active')?.dataset.source === id, b.id));
    }
    await assertPrivate(page);
  });
}

test('소스 전환 명시적 해제 대기 중 다른 소스 연결 금지', async t => {
  const { page, store, b, root, pause } = await switchPanel(t);
  const started = pause('disconnect');
  await activate(page, 'disconnect');
  await started();
  await root(b, true);
  assert.ok(await page.evaluate(() => !document.getElementById('cancel').disabled));
  await activate(page, 'cancel');
  store.release.resolve();
  await ready(page);
  assert.deepEqual(store.events, ['disconnect']);
  assert.ok(await page.evaluate(() => document.getElementById('run').disabled &&
    !document.getElementById('sources').open && !document.querySelector('#tables [data-key]')));
});

for (const [action, current] of [['cancel', true], ['cancel', false], ['cancel', 'error'], ['external', true]]) {
  test('소스 전환 지연 응답 격리 ' + action + ' ' + current, async t => {
    const { page, store, a, b, root, pause } = await switchPanel(t);
    store.current = current;
    const started = pause('connect');
    await root(b);
    await started();
    await root(b, true);
    await root(a);
    await activate(page, 'run');
    assert.deepEqual(store.events, ['connect']);
    if (action === 'cancel') {
      await activate(page, 'cancel');
      assert.equal(store.events.at(-1), 'cancel');
    } else {
      const key = [...store.entries.keys()].find(key => store.entries.get(key).id === b.id);
      store.entries.set(key, { ...b, host: 'changed.invalid', name: 'changed' });
      await page.evaluate(key => window.sourceChanged({ key }), key);
      await page.waitForFunction(() => [...document.querySelectorAll('#tables button')]
        .some(node => node.title === 'changed'));
    }
    store.release.resolve();
    await ready(page);
    assert.ok(await page.evaluate(() => !document.getElementById('sources').open &&
      document.getElementById('sql').value === 'SELECT 41;' &&
      document.querySelectorAll('#tabs [data-tab]').length === 1 && !document.querySelector('#tables [data-key]')));
    assert.equal(await page.locator('#run').isEnabled(), current === true);
    assert.ok(store.safe);
    assert.deepEqual(store.events, ['connect', ...(action === 'cancel' ? ['cancel'] : []), 'forgetTemporary', 'isCurrent']);
  });
}

test('소스 전환 취소 직후 원본 확인이 끝나기 전 실행 금지', async t => {
  const { page, store, b, root, pause } = await switchPanel(t);
  const rpc = store.rpc;
  const checking = Promise.withResolvers();
  const answer = Promise.withResolvers();
  store.rpc = async (op, input) => {
    const response = await rpc(op, input);
    if (op !== 'isCurrent') return response;
    checking.resolve();
    await answer.promise;
    return response;
  };
  const started = pause('connect');
  await root(b);
  await started();
  await activate(page, 'cancel');
  store.release.resolve();
  await Promise.race([checking.promise, new Promise((_, reject) =>
    setTimeout(() => reject(new Error('원본 확인 요청 없음')), 2500).unref())]);
  try {
    assert.ok(await page.locator('#run').isDisabled());
    await activate(page, 'run');
    assert.deepEqual(store.events, ['connect', 'cancel', 'forgetTemporary', 'isCurrent']);
  } finally { answer.resolve(); }
  await ready(page);
  assert.ok(await page.locator('#run').isEnabled());
});

test('소스 전환 외부 설정 재조회 중과 읽기 실패 뒤 이전 대상 차단', async t => {
  const { page, store, b, root } = await switchPanel(t);
  const key = [...store.entries.keys()].find(key => store.entries.get(key).id === b.id);
  await page.evaluate(key => {
    const storage = window.orca.storage;
    const get = storage.get;
    storage.get = requested => requested !== key ? get(requested) : new Promise((_, reject) => {
      window.failRead = () => {
        storage.get = get;
        reject(new Error());
      };
    });
    window.sourceChanged({ key });
  }, key);
  await page.waitForFunction(() => !!window.failRead);
  await root(b);
  await root(b, true);
  assert.deepEqual(store.events, []);
  await page.evaluate(() => window.failRead());
  await ready(page);
  await root(b);
  await ready(page);
  assert.ok(!store.events.includes('connect') && store.used.length === 1);
  assert.ok(await page.evaluate(() => !document.getElementById('sources').open &&
    document.getElementById('status').dataset.error === 'true' &&
    document.getElementById('status').textContent.includes('데이터 소스 관리')));
  await page.evaluate(key => window.sourceChanged({ key }), key);
  await ready(page);
  assert.ok(!store.events.includes('connect'));
  await root(b);
  await ready(page);
  assert.deepEqual(store.used, [1, 2]);
});

test('소스 전환 승인 대기 중 차단과 취소 뒤 승인 재사용 금지', async t => {
  const { page, store, b, root } = await switchPanel(t);
  await activate(page, 'write');
  await activate(page, 'run');
  await page.waitForFunction(() => document.getElementById('confirm').open);
  await root(b, true);
  await activate(page, 'run');
  assert.deepEqual(store.events, ['prepareWrite']);
  await saveForm(page, 'reject');
  await root(b);
  await ready(page);
  await activate(page, 'approve');
  assert.deepEqual(store.events, ['prepareWrite', 'cancel', 'connect']);
  assert.ok(await page.evaluate(() => document.getElementById('write').disabled &&
    !document.getElementById('write').checked && !document.getElementById('confirm').open));
});

test('보안 저장 재선택과 두 연결 요청 참조 재사용', async t => {
  const { page, store } = await credentialPage(t);
  await saveForm(page);
  assert.deepEqual(store.events, ['saveCredential', 'set', 'set']);
  await saveForm(page, 'testConnection');
  await saveForm(page, 'open');
  assert.deepEqual(store.used, [1, 1]);
  assert.equal(await tabs(page).count(), 1);
});

test('보안 저장 명시 교체와 비밀번호만 삭제', async t => {
  const { page, store } = await credentialPage(t);
  await passwordDisplay(page, true);
  await editSetting(page, 'password', 'PASSWORD_MARKER_2');
  assert.ok(await page.evaluate(() => !document.getElementById('password').matches(':placeholder-shown')));
  await saveForm(page);
  assert.deepEqual(store.events.slice(2), ['saveCredential', 'set', 'removeUnusedCredential']);
  assert.ok(store.safe && store.vault.size === 1 && !store.retired.size);
  await reopen(page, store);
  await chooseSource(page, 'A');
  await passwordDisplay(page, true);
  await saveForm(page, 'testConnection');
  assert.deepEqual(store.used, [2]);
  await saveForm(page, 'forgetPassword');
  await passwordDisplay(page, false);
  assert.ok(store.noMaskSent);
  assert.ok(store.vault.size === 0 && store.entries.size === 1 && ![...store.entries.values()][0].credentialRef);
});

test('보안 저장 일반 설정 기록 실패 시 신규 참조 정리', async t => {
  const { page, store } = await credentialPage(t);
  store.fail = true;
  await editSetting(page, 'password', 'PASSWORD_MARKER_2');
  await saveForm(page);
  assert.deepEqual(store.events.slice(2), ['saveCredential', 'set', 'removeCredential']);
  const [row] = store.entries.values();
  assert.ok(store.vault.size === 1 && store.vault.get(row.credentialRef)?.generation === 1);
  assert.ok(await page.evaluate(() => document.getElementById('notice').dataset.error === 'true' &&
    !/PASSWORD_MARKER|STORE_MARKER/.test(document.body.textContent)));
});

test('보안 저장 삭제 실패 시 소스 유지와 재시도 순서', async t => {
  const { page, store } = await credentialPage(t);
  store.reject = 'removeCredential';
  await saveForm(page, 'removeProfile');
  assert.ok(store.vault.size === 1 && store.entries.size === 1);
  assert.ok(await page.evaluate(() => document.getElementById('notice').dataset.error === 'true'));
  store.reject = null;
  await saveForm(page, 'removeProfile');
  assert.deepEqual(store.events.slice(-2), ['removeCredential', 'delete']);
  assert.ok(store.vault.size === 0 && store.entries.size === 0);
});


async function assertPrivate(page) {
  assert.ok(await page.evaluate(() => {
    const get = id => document.getElementById(id);
    return !window.accessedSecrets && !/PASSWORD_MARKER|SECRET_MARKER|KEY_MARKER|STORE_MARKER|[a-f0-9]{64}/i
      .test(document.body.textContent + get('url').value);
  }));
}

test('보안 저장 대상 변경은 두 요청 전 차단', async t => {
  const { page, store } = await credentialPage(t);
  for (const [field, value] of Object.entries({
    engine: 'mysql', host: 'changed.invalid', port: '4408', user: 'another_user',
    database: 'other_db', tls: null, verifyCertificate: null, readOnly: null
  })) {
    await chooseSource(page, 'A', true);
    if (value === null) await activate(page, field);
    else await editSetting(page, field, value);
    await passwordDisplay(page, false);
    for (const action of ['testConnection', 'open']) {
      await saveForm(page, action);
      assert.equal(store.used.length, 0, field);
      assert.ok(await page.evaluate(() => {
        const notice = document.getElementById('notice');
        return notice.dataset.error === 'true' && /다시 입력|삭제/.test(notice.textContent);
      }), field);
    }
  }
  assert.deepEqual(store.events, ['saveCredential', 'set']);
  await assertPrivate(page);
});

test('보안 저장 복제와 소스 간 참조 격리', async t => {
  const { page, store } = await credentialPage(t);
  await editSetting(page, 'password', 'PASSWORD_MARKER_2');
  await activate(page, 'duplicateProfile');
  assert.ok(await page.evaluate(() => !document.getElementById('password').value && document.getElementById('forgetPassword').hidden));
  await rename(page, 'B');
  await saveForm(page);
  assert.ok(store.safe && store.entries.size === 2 && ![...store.entries.values()].find(row => row.name === 'B')?.credentialRef);
  await saveForm(page, 'testConnection');
  assert.deepEqual(store.used, [0]);
  await editSetting(page, 'password', 'PASSWORD_MARKER_2');
  await saveForm(page);
  await chooseSource(page, 'A', true);
  await saveForm(page, 'testConnection');
  await chooseSource(page, 'B', true);
  await saveForm(page, 'testConnection');
  assert.deepEqual(store.used, [0, 1, 2]);
  await assertPrivate(page);
});

test('보안 저장 CA 재입력 및 지문 일치 필요', async t => {
  const { page, store } = await credentialPage(t, true);
  const [row] = store.entries.values();
  assert.ok(row.credentialCaHash === createHash('sha256').update('KEY_MARKER').digest('hex'));
  assert.ok(await page.evaluate(() => !document.getElementById('ca').value &&
    document.getElementById('passwordState').textContent.includes('CA')));
  for (const ca of ['', 'KEY_MARKER_CHANGED']) {
    await editSetting(page, 'ca', ca);
    await passwordDisplay(page, false);
    await saveForm(page, 'testConnection');
    await saveForm(page, 'open');
    assert.equal(store.used.length, 0);
    assert.ok(await page.evaluate(() => document.getElementById('notice').dataset.error === 'true' &&
      ['passwordState', 'notice', 'status'].every(id => {
        const message = document.getElementById(id).textContent;
        return message.includes('CA') && !/비밀번호를 다시 입력|비밀번호 재입력/.test(message);
      })));
  }
  await editSetting(page, 'ca', '  KEY_MARKER  ');
  await passwordDisplay(page, true);
  await saveForm(page, 'testConnection');
  assert.deepEqual(store.used, [1]);
  assert.ok(store.noMaskSent && store.writes === 1);
  await assertPrivate(page);
});

test('보안 저장 거부 시 일반 설정과 이전 비밀번호 유지', async t => {
  const { page, store } = await credentialPage(t);
  store.reject = 'saveCredential';
  await editSetting(page, 'password', 'PASSWORD_MARKER_2');
  await saveForm(page);
  assert.deepEqual(store.events, ['saveCredential', 'set', 'saveCredential']);
  assert.ok(await page.evaluate(() => document.getElementById('notice').dataset.error === 'true'));
  await assertPrivate(page);
  await chooseSource(page, 'A', true);
  await saveForm(page, 'testConnection');
  assert.deepEqual(store.used, [1]);
});

test('보안 저장 이미 폐기된 참조 삭제', async t => {
  const { page, store } = await credentialPage(t);
  store.vault.clear();
  await saveForm(page, 'forgetPassword');
  assert.deepEqual(store.events.slice(-2), ['removeCredential', 'set']);
  assert.ok(store.entries.size === 1 && ![...store.entries.values()][0].credentialRef);
  await assertPrivate(page);
});


async function passwordDisplay(page, saved) {
  const result = await page.evaluate(async saved => {
    await new Promise(requestAnimationFrame);
    const field = document.getElementById('password');
    return field.type === 'password' && field.value === '' &&
      (saved ? field.placeholder === '●'.repeat(6) && field.matches(':placeholder-shown') :
        !field.placeholder.includes('●')) && !document.body.textContent.includes('●'.repeat(6));
  }, saved);
  assert.ok(result);
  await assertPrivate(page);
}

test('재열기 명시 저장과 새 패널 재선택 및 탐색기 재연결', async t => {
  const store = credentialStore();
  let page = await storedPanel(t, store);
  await sourceForm(page, 'A');
  await passwordDisplay(page, false);
  await editSetting(page, 'password', 'PASSWORD_MARKER');
  await saveForm(page);
  const [saved] = store.entries.values();
  assert.ok(saved?.credentialRef && store.vault.get(saved.credentialRef)?.id === saved.id);
  await activate(page, 'closeSources');
  await chooseSource(page, 'A');
  await passwordDisplay(page, true);
  await saveForm(page);
  assert.ok(store.safe && [...store.entries.values()][0]?.credentialRef === saved.credentialRef);
  assert.deepEqual(store.events, ['saveCredential', 'set', 'set']);
  await assertPrivate(page);
  await page.close();

  page = await storedPanel(t, store);
  await chooseSource(page, 'A');
  await passwordDisplay(page, true);
  assert.deepEqual(store.events, ['saveCredential', 'set', 'set']);
  await saveForm(page, 'testConnection');
  await saveForm(page, 'open');
  assert.equal(await tabs(page).count(), 1);
  await saveForm(page, 'disconnect');
  await saveForm(page, 'reconnect');
  assert.ok(await page.evaluate(() => !document.getElementById('sources').open));
  assert.deepEqual(store.events.slice(3), ['testConnection', 'connect', 'disconnect', 'connect']);
  assert.deepEqual(store.used, [1, 1, 1]);
  assert.ok(store.safe && store.noMaskSent);
});

// 비밀번호를 기억하지 않고 직전 성공 응답과 대상, 합성 입력의 구분 번호만 대조한다.
function connectedStore() {
  const store = credentialStore();
  const request = store.rpc;
  const storage = store.request;
  let pending, written, verified, issued;
  store.request = async (page, op, key, value) => {
    if (key?.startsWith(retiredPrefix)) return storage(page, op, key, value);
    if (op === 'set') {
      written = value.credentialRef;
      verified = false;
    }
    const result = await storage(page, op, key, value);
    if (op === 'get' && written && result?.credentialRef === written) verified = true;
    return result;
  };
  store.rpc = async (op, input) => {
    if (op === 'persistCredential') {
      checkTracking(store, input.sourceId);
      store.events.push(op);
      store.started?.resolve();
      const expected = pending;
      pending = undefined;
      store.safe &&= !!expected && Object.keys(input).sort().join() === 'connectionId,documentId,generation,handle,sourceId' &&
        Object.entries(expected.scope).every(([key, value]) => input[key] === value);
      if (store.delayPersist) await store.delayPersist;
      if (!store.safe || store.persistError) return { ok: false, code: store.persistError ?? 'CREDENTIAL_INVALID' };
      const credentialRef = crypto.randomUUID();
      remember(store, credentialRef, expected.entry);
      issued = { ...expected.scope, credentialRef };
      return { ok: true, credentialRef };
    }
    if (op === 'discardTemporaryHandle') {
      store.events.push(op);
      store.safe &&= verified && !!issued && issued.credentialRef === written && Object.keys(input).length === 6 &&
        Object.entries(issued).every(([key, value]) => input[key] === value);
      issued = undefined;
      return store.discardError ? { ok: false, code: store.discardError } : { ok: true };
    }
    if (op === 'removeCredential' && issued && input.credentialRef === issued.credentialRef) {
      store.safe &&= ![...store.entries.values()].some(row => row.credentialRef === issued.credentialRef);
    }
    if (op === 'isCurrent') {
      store.events.push(op);
      return input.connectionId === store.active;
    }
    const result = request(op, input);
    if (op !== 'connect' || !result.id) return result;
    result.id = store.active = crypto.randomUUID();
    const { remote, temporary, readOnly } = input;
    if (temporary && !temporary.handle) {
      const { documentId, sourceId, generation, confirmed } = temporary;
      const number = ['PASSWORD_MARKER', 'PASSWORD_MARKER_2'].indexOf(remote.password) + 1;
      store.safe &&= confirmed === true && !!documentId && !!sourceId && generation >= 1 && !!number;
      pending = {
        scope: { connectionId: result.id, documentId, sourceId, generation, handle: result.temporaryHandle },
        entry: { id: sourceId, generation: number, target: credentialTarget({ sourceId, remote, readOnly }) }
      };
    }
    return result;
  };
  return store;
}

async function connectInput(page, name, second = false) {
  await sourceForm(page, name);
  await editSetting(page, 'database', name);
  if (second) {
    await activate(page, 'readOnly');
    await activate(page, 'tls');
  }
  await editSetting(page, 'password', second ? 'PASSWORD_MARKER_2' : 'PASSWORD_MARKER');
}

test('연결 저장 안내와 두 소스의 새 문서 복원 및 저장 참조 왕복', async t => {
  const store = connectedStore();
  let page = await storedPanel(t, store);
  for (const [i, name] of ['A', 'B'].entries()) {
    await connectInput(page, name, !!i);
    assert.ok(await page.evaluate(() => {
      const hint = document.getElementById('connectSaveHint'), open = document.getElementById('open');
      return hint?.checkVisibility() && open.getAttribute('aria-describedby')?.split(/\s+/).includes(hint.id) &&
        /저장/.test(hint.innerText) && /비밀번호/.test(hint.innerText) &&
        /저장/.test(document.getElementById('passwordState').innerText);
    }));
    await saveForm(page, 'open');
    assert.ok(store.safe && store.entries.size === i + 1 && store.vault.size === i + 1);
    assert.ok(await page.evaluate(() => !document.getElementById('run').disabled &&
      !document.getElementById('password').value && /저장/.test(document.getElementById('status').innerText)));
    await assertPrivate(page);
  }
  const sequence = ['connect', 'persistCredential', 'set', 'discardTemporaryHandle'];
  assert.deepEqual(store.events, [...sequence, ...sequence]);
  const [a, b] = store.entries.values();
  assert.ok(a.id !== b.id && a.credentialRef !== b.credentialRef && !a.readOnly && b.readOnly && a.tls && !b.tls);
  await page.close();
  store.events.length = store.used.length = 0;
  page = await storedPanel(t, store);
  assert.deepEqual(store.events, []);
  await chooseSource(page, 'A');
  await passwordDisplay(page, true);
  await saveForm(page, 'testConnection');
  await saveForm(page, 'open');
  for (const row of [b, a, b]) {
    await page.evaluate(id => document.querySelector('#tables [data-source="' + id + '"]:not([data-key])').click(), row.id);
    await ready(page);
    assert.ok(await page.evaluate(id => document.querySelector('#tabs [aria-selected=true]').dataset.source === id, row.id));
  }
  assert.deepEqual(store.used, [1, 1, 2, 1, 2]);
  assert.deepEqual(store.events, ['testConnection', 'connect', 'connect', 'connect', 'connect']);
  assert.ok(store.writes === 2 && store.vault.has(a.credentialRef) && store.vault.has(b.credentialRef));
  assert.ok(store.safe && store.noMaskSent && store.vault.size === 2);
  await assertPrivate(page);
});

for (const [mode, code] of [
  ['정상'], ['미반영'], ['재조회 불명'],
  ...['CREDENTIAL_INVALID', 'CREDENTIAL_NOT_FOUND', 'CREDENTIAL_STORAGE'].flatMap(code =>
    [['거부', code], ['정리 실패', code]])
]) {
  test('연결 저장 편집 교체 ' + mode + (code ? ' ' + code : ''), async t => {
    const store = connectedStore();
    const page = await storedPanel(t, store);
    await connectInput(page, 'A');
    await saveForm(page);
    const [old] = store.entries.values();
    assert.ok(old?.credentialRef);
    await editSetting(page, 'password', 'PASSWORD_MARKER_2');
    if (mode === '거부') store.persistError = code;
    if (mode === '미반영') store.mode = 'noop';
    if (mode === '재조회 불명') store.failReadAfterWrite = true;
    if (mode === '정리 실패') store.discardError = code;
    store.events.length = 0;
    await saveForm(page, 'open');
    assert.ok(store.safe && store.noMaskSent && await page.locator('#run').isEnabled());
    assert.equal(await tabs(page).count(), 1);
    assert.deepEqual(store.events.slice(0, 2), ['connect', 'persistCredential']);
    const [row] = store.entries.values();
    const ok = mode === '정상';
    assert.ok(row.id === old.id && store.vault.has(row.credentialRef));
    if (ok) {
      assert.ok(!store.retired.size && store.tracking.includes('delete'));
      assert.ok(row.credentialRef !== old.credentialRef && !store.vault.has(old.credentialRef));
      assert.equal(store.vault.get(row.credentialRef)?.generation, 2);
      assert.deepEqual(store.events.slice(2).sort(), ['discardTemporaryHandle', 'removeUnusedCredential', 'set']);
    } else if (mode === '정리 실패') {
      assert.ok(row.credentialRef !== old.credentialRef && store.vault.has(old.credentialRef));
      assert.deepEqual(store.events.slice(2), ['set', 'discardTemporaryHandle']);
    } else if (mode === '재조회 불명') {
      assert.ok(row.credentialRef !== old.credentialRef && store.vault.has(old.credentialRef));
      assert.deepEqual(store.events.slice(2), ['set']);
    } else {
      assert.ok(row.credentialRef === old.credentialRef && store.vault.size === 1);
      assert.deepEqual(store.events.slice(2), mode === '거부' ? [] : ['set', 'removeCredential']);
    }
    assert.ok(await page.evaluate(mode => {
      const text = document.getElementById('status').textContent;
      return /연결/.test(text) && (mode === '정상' ? /저장/.test(text) :
        mode === '정리 실패' ? /정리|폐기/.test(text) : /실패|확인하지 못|확인할 수 없|미확인/.test(text));
    }, mode));
    await assertPrivate(page);
    if (mode === '정리 실패' || mode === '재조회 불명') await verifyUncertain(t, page, store);
    if (ok) {
      await reopen(page, store);
      await chooseSource(page, 'A');
      await passwordDisplay(page, true);
      await saveForm(page, 'testConnection');
      assert.equal(store.used.at(-1), 2);
      await saveForm(page, 'forgetPassword');
      await passwordDisplay(page, false);
      assert.ok(!store.vault.size && ![...store.entries.values()][0].credentialRef);
    }
  });
}

test('연결 저장 테스트와 접속 거부는 기존 참조 유지', async t => {
  const store = connectedStore();
  const page = await storedPanel(t, store);
  await connectInput(page, 'A');
  await saveForm(page);
  const [old] = store.entries.values();
  await editSetting(page, 'password', 'PASSWORD_MARKER_2');
  store.events.length = 0;
  await saveForm(page, 'testConnection');
  store.reject = 'connect';
  store.failureCode = 'AUTH_DENIED';
  await saveForm(page, 'open');
  assert.deepEqual(store.events, ['testConnection', 'connect']);
  assert.ok(store.safe && store.vault.size === 1 && store.vault.has(old.credentialRef));
  assert.equal(await tabs(page).count(), 0);
  await assertPrivate(page);
});

test('연결 저장 참조 발급 중 같은 문서 중복 저장 차단', async t => {
  const store = connectedStore();
  const page = await storedPanel(t, store);
  await connectInput(page, 'A');
  const pending = Promise.withResolvers();
  store.started = Promise.withResolvers();
  store.delayPersist = pending.promise;
  await activate(page, 'open');
  try {
    await Promise.race([store.started.promise, new Promise((_, reject) =>
      setTimeout(() => reject(new Error('저장 요청 없음')), 3000).unref())]);
    await activate(page, 'saveSource');
    await activate(page, 'open');
    assert.deepEqual(store.events, ['connect', 'persistCredential']);
  } finally { pending.resolve(); }
  await ready(page);
  assert.ok(store.safe && store.vault.size === 1);
  assert.deepEqual(store.events, ['connect', 'persistCredential', 'set', 'discardTemporaryHandle']);
});

test('연결 저장 적용만 하면 저장하지 않음', async t => {
  const store = connectedStore();
  const page = await storedPanel(t, store);
  await connectInput(page, 'A');
  await saveForm(page, 'apply');
  assert.ok(await page.evaluate(() => /변경되지|저장되지/.test(document.getElementById('notice').textContent)));
  await activate(page, 'closeSources');
  await chooseSource(page, 'A');
  await passwordDisplay(page, false);
  assert.ok(!store.vault.size && !store.entries.size && store.noMaskSent);
  assert.deepEqual(store.events, []);
  await reopen(page, store);
});

for (const action of ['saveSource', 'open']) {
  for (const mode of ['잠금 없음', '잠금 거부', '정책 모순']) {
    test('이전 참조 보호 ' + action + ' ' + mode, async t => {
      const store = connectedStore();
      const page = await storedPanel(t, store);
      await connectInput(page, 'A');
      await saveForm(page);
      const [old] = store.entries.values();
      if (mode === '정책 모순') {
        old.verifyCertificate = false;
        old.credentialCaHash = createHash('sha256').update(crypto.randomUUID()).digest('hex');
        await reopen(page, store);
        await chooseSource(page, 'A');
      } else {
        await page.evaluate(absent => Object.defineProperty(navigator, 'locks', {
          value: absent ? undefined : { request: async () => { throw Error(); } }
        }) && undefined, mode === '잠금 없음');
      }
      await editSetting(page, 'password', 'PASSWORD_MARKER_2');
      store.events.length = 0;
      await saveForm(page, action);
      const [current] = store.entries.values();
      const allowed = mode === '잠금 없음';
      assert.ok(store.safe && store.vault.has(old.credentialRef) && store.vault.has(current.credentialRef));
      assert.equal(store.vault.size, allowed ? 2 : 1);
      assert.equal(store.retired.size, allowed ? 1 : 0);
      assert.deepEqual(store.events, action === 'open' ?
        (allowed ? ['connect', 'persistCredential', 'set', 'discardTemporaryHandle'] : ['connect']) :
        (allowed ? ['saveCredential', 'set'] : []));
      if (allowed) await pendingCleanup(page);
    });
  }
}

async function pendingCleanup(page) {
  assert.ok(await page.evaluate(() => ['notice', 'status'].some(id =>
    /정리/.test(document.getElementById(id).textContent))));
}

async function reopenTracked(t) {
  const store = connectedStore();
  let page = await storedPanel(t, store);
  await connectInput(page, 'B', true);
  await saveForm(page);
  await activate(page, 'closeSources');
  await connectInput(page, 'A');
  await saveForm(page);
  const [peer, old] = store.entries.values();
  store.discardError = 'CREDENTIAL_STORAGE';
  await editSetting(page, 'password', 'PASSWORD_MARKER_2');
  store.events.length = 0;
  await saveForm(page, 'open');
  assert.deepEqual(store.events, ['connect', 'persistCredential', 'set', 'discardTemporaryHandle']);
  assert.ok(store.safe && store.retired.size === 1 && store.vault.size === 3 && await page.locator('#run').isEnabled());
  await pendingCleanup(page);
  await page.close();
  store.discardError = undefined;
  store.events.length = 0;
  page = await storedPanel(t, store);
  await chooseSource(page, 'A');
  await saveForm(page, 'testConnection');
  assert.deepEqual(store.events, ['testConnection']);
  assert.equal(store.used.at(-1), 2);
  store.events.length = 0;
  return { store, page, peer, old };
}

for (const mode of ['삭제', '교체', '확정 부재', 'CREDENTIAL_STORAGE', 'CREDENTIAL_INVALID', 'lost',
  '손상 행', '사용 중', '소유 불명', '경합']) {
  test('이전 참조 재개방 ' + mode, async t => {
    const { store, page, peer, old } = await reopenTracked(t);
    const [key] = store.retired.keys();
    const failure = ['CREDENTIAL_STORAGE', 'CREDENTIAL_INVALID', 'lost'].includes(mode);
    if (failure) store.unusedFailure = mode;
    if (mode === '확정 부재') store.vault.delete(old.credentialRef);
    if (mode === '소유 불명') store.retired.get(key).sourceId = peer.id;
    if (mode === '사용 중') {
      peer.credentialRef = old.credentialRef;
      await reopen(page, store);
      await chooseSource(page, 'A');
    }
    if (mode === '손상 행') store.entries.set('database.source.v1.' + crypto.randomUUID(), {});
    if (mode === '경합') {
      const request = store.request;
      store.request = async (...args) => {
        if (args[1] === 'get' && args[2] === key) peer.readOnly = !peer.readOnly;
        return request(...args);
      };
    }
    const replace = mode === '교체';
    if (replace) await editSetting(page, 'password', 'PASSWORD_MARKER');
    await saveForm(page, replace ? 'saveSource' : 'forgetPassword');
    const cleared = replace || mode === '삭제' || mode === '확정 부재';
    const attempts = store.events.filter(op => op === 'removeUnusedCredential').length;
    assert.equal(attempts, replace ? 2 : cleared || failure ? 1 : 0);
    assert.equal(store.events.filter(op => op === 'removeCredential').length, replace ? 0 : 1);
    assert.equal(store.retired.has(key), !cleared);
    assert.equal(store.vault.has(old.credentialRef), !cleared);
    assert.ok(store.safe && [...store.vault.values()].some(entry => entry.id === peer.id));
    if (!cleared) await pendingCleanup(page);
    if (failure) {
      store.unusedFailure = undefined;
      store.events.length = 0;
      await reopen(page, store);
      await chooseSource(page, 'A');
      assert.deepEqual(store.events, []);
      await editSetting(page, 'password', 'PASSWORD_MARKER');
      await saveForm(page);
      assert.deepEqual(store.events, ['saveCredential', 'set', 'removeUnusedCredential']);
      assert.ok(store.safe && !store.retired.size && !store.vault.has(old.credentialRef));
    }
  });
}

for (const mode of ['열거 누락', '지문 교체', '키 중복', '프로필 통지']) {
  test('이전 참조 선기록 ' + mode, async t => {
    const { page, store } = await credentialPage(t);
    const request = store.request;
    let scan = false, injected = false;
    store.request = async (...args) => {
      const [, op, key] = args;
      const result = await request(...args);
      if (store.writes === 2 && store.retired.size) {
        const [tracked] = store.retired.keys();
        if (op === 'keys' && mode !== '프로필 통지') {
          injected = true;
          if (mode === '열거 누락') return result.filter(k => k !== tracked);
          if (mode === '키 중복') return [...result, tracked];
          store.retired.get(tracked).binding = createHash('sha256').update(crypto.randomUUID()).digest('hex');
        }
        if (op === 'get' && key === tracked) scan = true;
        if (mode === '프로필 통지' && scan && op === 'get' && key.startsWith('database.source.') && !injected) {
          injected = true;
          await page.evaluate(key => { window.sourceChanged({ key }); }, key);
        }
      }
      return result;
    };
    await editSetting(page, 'password', 'PASSWORD_MARKER_2');
    await saveForm(page);
    assert.ok(injected && store.safe && store.retired.size === 1 && store.vault.size === 2);
    assert.deepEqual(store.events.slice(2), ['saveCredential', 'set']);
  });
}

async function verifyUncertain(t, page, store) {
  assert.ok(store.retired.size === 1 && store.tracking.includes('set'));
  store.mode = undefined;
  await page.close();
  const fresh = await storedPanel(t, store);
  await chooseSource(fresh, 'A');
  await passwordDisplay(fresh, true);
  const before = store.events.length;
  await saveForm(fresh, 'open');
  assert.ok(store.safe && store.used.at(-1) === 2 && store.vault.size === 2);
  assert.deepEqual(store.events.slice(before), ['connect']);
  await assertPrivate(fresh);
}

test('연결 저장 별도 저장 경로 재조회 불명 뒤 새 문서 복원', async t => {
  const store = connectedStore();
  const page = await storedPanel(t, store);
  await connectInput(page, 'A');
  await saveForm(page);
  const [old] = store.entries.values();
  await editSetting(page, 'password', 'PASSWORD_MARKER_2');
  store.failReadAfterWrite = true;
  store.events.length = 0;
  await saveForm(page);
  const [row] = store.entries.values();
  assert.ok(row.credentialRef !== old.credentialRef && store.vault.has(old.credentialRef) &&
    store.vault.has(row.credentialRef));
  assert.deepEqual(store.events, ['saveCredential', 'set']);
  await verifyUncertain(t, page, store);
});

test('연결 저장 표시 문자 입력은 접속과 저장 모두 차단', async t => {
  const { page, store } = await credentialPage(t);
  store.events.length = 0;
  for (const mark of ['●', '•']) {
    await editSetting(page, 'password', mark.repeat(6));
    for (const id of ['open', 'saveSource', 'testConnection']) {
      await saveForm(page, id);
      assert.ok(await page.evaluate(() => document.getElementById('notice').dataset.error === 'true'));
    }
  }
  assert.deepEqual(store.events, []);
  assert.ok(store.safe && store.noMaskSent && store.vault.size === 1);
});

for (const code of ['CREDENTIAL_INVALID', 'CREDENTIAL_NOT_FOUND', 'CREDENTIAL_STORAGE']) {
  test('재열기 참조 오류 처리 ' + code, async t => {
    const { page, store } = await credentialPage(t);
    await passwordDisplay(page, true);
    store.reject = 'testConnection';
    store.failureCode = code;
    await saveForm(page, 'testConnection');
    await passwordDisplay(page, false);
    assert.ok(await page.evaluate(code => {
      const messages = ['notice', 'status'].map(id => document.getElementById(id));
      return messages.every(node => node.dataset.error === 'true' && !node.textContent.includes(code) &&
        (code === 'CREDENTIAL_STORAGE' ? /저장소|권한/ : code === 'CREDENTIAL_INVALID' ? /일치|대상|유효/ : /없|삭제|찾을 수/).test(node.textContent));
    }, code));
    store.reject = null;
    await saveForm(page, 'open');
    if (code === 'CREDENTIAL_STORAGE') {
      assert.deepEqual(store.used, [1]);
      assert.equal(await tabs(page).count(), 1);
    } else {
      assert.deepEqual(store.events, ['saveCredential', 'set', 'testConnection']);
      assert.equal(await tabs(page).count(), 0);
    }
    assert.ok(store.safe && store.noMaskSent && store.writes === 1);
    await assertPrivate(page);
  });
}

// 부모의 CSS 숨김만 사용한다. 문서 가시성 이벤트를 강제로 보내지 않는다.
async function hiddenRoundTrip(frame) {
  const parent = frame.page();
  for (const hidden of [true, false]) {
    assert.ok(await parent.evaluate(async hidden => {
      const node = document.querySelector('iframe');
      node.style.display = hidden ? 'none' : 'block';
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return (node.offsetWidth === 0 && node.offsetHeight === 0) === hidden;
    }, hidden));
  }
}

async function framedPanel(t, store) {
  const parent = await panel(t, 1200, 800, store, true);
  const frame = parent.frames()[1];
  await ready(frame);
  return frame;
}

function assertSavedFixture(store) {
  const [row] = store.entries.values();
  assert.ok(store.safe && store.writes === 1 && store.entries.size === 1 && row.driver === 'sqlite' &&
    !('credentialRef' in row) && row.name !== 'edited');
}

test('외부 탭 숨김 후 편집기와 탐색기 및 결과 상태 유지', async t => {
  const store = sourceStore();
  const frame = await framedPanel(t, store);
  await openFixture(frame);
  await ready(frame);
  await activate(frame, 'newConsole');
  await frame.evaluate(() => {
    const original = orca.plugin.request;
    orca.plugin.request = async (...args) => {
      const result = await original(...args);
      if (args[0] === 'database.query') result.rows = Array.from({ length: 150 }, (_, i) => ['row' + i]);
      return result;
    };
  });
  await activate(frame, 'run');
  await frame.waitForFunction(() => document.querySelectorAll('#grid tbody tr').length === 150);
  await editSetting(frame, 'filter', 'row1');
  await editSetting(frame, 'tableSearch', 'prod');
  await editSetting(frame, 'sql', 'SELECT 2;\n'.repeat(60));
  assert.ok(await frame.evaluate(() => {
    const get = id => document.getElementById(id);
    document.querySelector('#grid .db-sort').click();
    document.querySelector('#grid tbody td').click();
    get('grid').scrollTop = 100;
    get('sql').setSelectionRange(12, 17, 'backward');
    get('sql').scrollTop = 110;
    window.snapshot = () => JSON.stringify([
      get('sql').value, get('sql').selectionStart, get('sql').selectionEnd, get('sql').selectionDirection,
      get('sql').scrollTop, get('grid').scrollTop, get('grid').innerHTML, get('filter').value,
      get('tableSearch').value, get('tables').innerHTML, get('tabs').innerHTML, get('connection').textContent,
      get('run').disabled, window.calls.length
    ]);
    window.prior = window.snapshot();
    return get('grid').scrollTop > 0 && get('sql').scrollTop > 0 && !get('run').disabled &&
      !!document.querySelector('#grid [aria-sort="ascending"]') && !!document.querySelector('#grid td.is-selected') &&
      !!document.querySelector('#tables [data-key]') && document.querySelectorAll('.db-tab').length === 2;
  }));
  await hiddenRoundTrip(frame);
  assert.ok(await frame.evaluate(() => window.snapshot() === window.prior));
  await activate(frame, 'editSource');
  await frame.evaluate(() => {
    const name = document.getElementById('sourceName');
    name.value = crypto.randomUUID();
    name.dispatchEvent(new Event('input', { bubbles: true }));
    window.unsavedName = name.value;
    window.prior = window.snapshot();
  });
  await hiddenRoundTrip(frame);
  assert.ok(await frame.evaluate(() => document.getElementById('sources').open));
  assert.ok(await frame.evaluate(() => document.getElementById('sourceName').value === window.unsavedName));
  assert.ok(await frame.evaluate(() => window.snapshot() === window.prior));
  assertSavedFixture(store);
});

test('외부 탭 숨김 시 대기 중인 일회 승인 폐기', async t => {
  const frame = await framedPanel(t, sourceStore());
  await configureFixture(frame);
  await activate(frame, 'readOnly');
  await saveForm(frame, 'open');
  await editSetting(frame, 'sql', 'UPDATE products SET id = 2');
  await activate(frame, 'write');
  await activate(frame, 'run');
  await frame.waitForFunction(() => document.getElementById('confirm').open);
  await hiddenRoundTrip(frame);
  assert.ok(await frame.evaluate(() => !document.getElementById('confirm').open));
  await activate(frame, 'approve');
  assert.ok(await frame.evaluate(() => !window.calls.some(c => c.op === 'commitWrite') &&
    window.calls.filter(c => c.op === 'prepareWrite').length === 1));
});

test('외부 탭 숨김 시 폼 비밀번호 제거', async t => {
  const frame = await framedPanel(t, sourceStore());
  await sourceForm(frame, 'A');
  await frame.evaluate(() => {
    const input = document.getElementById('password');
    input.value = crypto.randomUUID();
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await hiddenRoundTrip(frame);
  assert.ok(await frame.evaluate(() => !document.getElementById('password').value && !window.calls.length));
});

// 호스트 식별자가 없는 같은 실행의 다른 프레임과 폐기 후 새 프레임만 모의한다.
test('외부 탭 식별 불가 시 다른 프레임과 폐기 후 새 문서 격리', async t => {
  const store = sourceStore();
  const first = await framedPanel(t, store);
  const parent = first.page();
  await openFixture(first);
  await ready(first);
  await saveForm(first, 'run');
  await first.waitForFunction(() => document.querySelector('#grid tbody td'));
  await first.evaluate(() => {
    const field = document.getElementById('sql');
    field.value = crypto.randomUUID();
    field.dispatchEvent(new Event('input', { bubbles: true }));
    window.beforeRemoval = field.value;
  });
  const addEmptyFrame = async () => {
    const attached = parent.waitForEvent('frameattached');
    await parent.evaluate(() => document.body.append(document.querySelector('iframe').cloneNode()));
    const next = await attached;
    await ready(next);
    await next.waitForSelector('#tables [data-source]:not([data-key])');
    assert.ok(await next.evaluate(() => !window.calls.length && !document.querySelector('.db-tab, #grid tbody td, #tables [data-key]') &&
      document.querySelectorAll('#tables [data-source]').length === 1 &&
      !document.getElementById('sql') && !document.getElementById('confirm').open &&
      document.getElementById('run').disabled));
    return next;
  };
  const other = await addEmptyFrame();
  assert.ok(await first.evaluate(() => document.getElementById('sql').value === window.beforeRemoval &&
    window.calls.map(call => call.op).join() === 'connect,query'));
  await parent.evaluate(() => document.querySelector('iframe').remove());
  assert.ok(first.isDetached());
  await addEmptyFrame();
  assert.ok(await other.evaluate(() => !window.calls.length && !document.querySelector('.db-tab')));
  assertSavedFixture(store);
});

for (const [width, version, variant] of [
  [390, manifest.version, '현행'], [1200, '12.34.56', '신규'], [390, null, '미치환'],
  [1200, '0.2.0', '구버전'], [1200, '0.4.0-rc.1', '사전 출시'],
]) {
  test('패널 제목과 도구 모음 ' + width + ' ' + variant, async t => {
    const page = await panel(t, width, 844, undefined, false, version);
    assert.ok(await page.evaluate(version => {
      const get = id => document.getElementById(id);
      const badge = get('dbVersion'), title = badge.parentElement;
      const tools = get('editSource').parentElement;
      const box = node => node.getBoundingClientRect();
      const inside = (node, parent) => box(node).width > 0 && box(node).height > 0 &&
        box(node).left >= box(parent).left && box(node).right <= Math.min(innerWidth, box(parent).right) + 1;
      const range = document.createRange();
      range.selectNodeContents(title.firstChild);
      const label = box(range);
      const correct = version ? badge.textContent === 'v' + version && inside(badge, title) &&
        box(badge).left >= label.right - 1 && box(badge).top < label.bottom && box(badge).bottom > label.top &&
        title.scrollWidth <= title.clientWidth + 1 : badge.hidden && !badge.textContent;
      const current = get('updateVersion').textContent.trim();
      const updateCorrect = version ? current === badge.textContent : current === '버전 확인 불가';
      return correct && updateCorrect && !get('updatesPanel').textContent.includes('__ORCA_PLUGIN_VERSION__') &&
        title.firstChild.textContent.trim() === '데이터베이스' && inside(title, get('sidebar')) &&
        !document.querySelector('aside :is(#addSource,#copySource,#deleteSource)') &&
        tools.lastElementChild === get('settings') && !!get('settings').querySelector('svg') &&
        [...tools.children].every(button => inside(button, get('sidebar'))) && !get('editSource').disabled;
    }, version));
    await activate(page, 'editSource');
    assert.ok(await page.evaluate(() => document.getElementById('sources').open &&
      ['newProfile','duplicateProfile','removeProfile'].every(id =>
        document.querySelector('#sources #' + id)?.checkVisibility())));
  });
}

for (const edited of [false, true]) {
  test('삭제 확인 취소 경로와 중복 실행 차단 ' + (edited ? '편집' : '연결'), async t => {
    const { page, store } = await credentialPage(t);
    await saveForm(page, 'open');
    await activate(page, 'editSource');
    await page.evaluate(edited => {
      const get = id => document.getElementById(id);
      for (const id of edited ? ['sourceName','password'] : []) {
        get(id).value = crypto.randomUUID();
        get(id).dispatchEvent(new Event('input', { bubbles: true }));
      }
      window.formState = () => [get('sourceName').value, get('password').value, get('connection').textContent,
        get('tabs').innerHTML, get('disconnect').disabled].join('|');
    }, edited);
    await ready(page);
    const connected = await page.evaluate(() => {
      window.beforeCancel = window.formState();
      return !document.getElementById('disconnect').disabled;
    });
    if (!edited) assert.ok(connected);
    const before = store.events.length;
    for (const action of ['cancelDelete', 'closeDelete', 'cancel']) {
      await activate(page, 'removeProfile');
      assert.ok(await page.evaluate(() => document.getElementById('deleteDialog').open &&
        document.activeElement.id === 'cancelDelete' && document.getElementById('deleteTarget').textContent ===
        document.querySelector('#profiles button').textContent.trim()));
      if (action === 'cancel') {
        await page.evaluate(() => document.getElementById('deleteDialog').requestClose());
      } else await activate(page, action);
      assert.ok(await page.evaluate(() => !document.getElementById('deleteDialog').open &&
        document.getElementById('sources').open && window.formState() === window.beforeCancel));
      assert.ok(store.events.length === before && store.entries.size === 1 && store.vault.size === 1);
    }
    await page.evaluate(() => {
      for (const id of ['removeProfile','confirmDelete','confirmDelete']) document.getElementById(id).click();
    });
    await ready(page);
    assert.deepEqual(store.events.slice(before), ['removeCredential', ...(connected ? ['forgetTemporary'] : []), 'delete']);
    assert.ok(!store.entries.size && !store.vault.size && !await tabs(page).count());
  });
}

test('삭제 확인 중 다른 패널에서 대상 변경', async t => {
  const { page, store } = await credentialPage(t);
  const peer = await storedPanel(t, store);
  await chooseSource(peer, 'A');
  await activate(page, 'removeProfile');
  await rename(peer, 'changed');
  await saveForm(peer);
  await page.waitForFunction(() => document.querySelector('#tables [data-source]')?.textContent.trim() === 'changed');
  const before = store.events.length;
  await activate(page, 'confirmDelete');
  await ready(page);
  assert.ok(store.events.length === before && store.entries.size === 1 && store.vault.size === 1);
  assert.ok(await page.evaluate(() => !document.getElementById('deleteDialog').open));
});

test('삭제 확인 임시 소스의 취소와 삭제', async t => {
  const store = sourceStore();
  const page = await storedPanel(t, store);
  await sourceForm(page, 'A', true);
  await saveForm(page, 'apply');
  await activate(page, 'removeProfile');
  assert.ok(await page.evaluate(() => document.getElementById('deleteDialog').open &&
    document.getElementById('deleteTarget').textContent === document.getElementById('sourceName').value));
  await activate(page, 'cancelDelete');
  assert.equal(await page.locator('#tables [data-source]').count(), 1);
  await saveForm(page, 'removeProfile');
  assert.equal(await page.locator('#tables [data-source]').count(), 0);
  assert.ok(!store.writes && !await page.evaluate(() => window.calls.length));
});

test('패널 설정 업데이트와 테마 탭 전환 시 설치 상태만 확인하고 자동 갱신은 기본으로 끈다', async t => {
  const store = sourceStore();
  store.theme = 'dark';
  const page = await panel(t, 390, 844, store);
  await ready(page);
  await page.waitForFunction(() => document.getElementById('themeMode').value === 'dark');
  await page.context().setOffline(true);
  await page.waitForFunction(() => !navigator.onLine);
  const counts = () => [store.reads, store.writes, store.themeReads, store.themeWrites, store.theme];
  const before = counts();
  await activate(page, 'settings');
  for (const name of ['theme', 'updates', 'theme']) {
    await activate(page, name + 'Tab');
    assert.ok(await page.evaluate(name => {
      const get = id => document.getElementById(id);
      const tab = get(name + 'Tab'), box = get('settingsDialog').getBoundingClientRect();
      const updates = get('updatesPanel'), status = get('updateStatus');
      return get('settingsDialog').open && box.left >= 0 && box.right <= innerWidth &&
        tab === document.activeElement && tab.getAttribute('aria-selected') === 'true' &&
        !get(name + 'Panel').hidden && get(name === 'theme' ? 'updatesPanel' : 'themePanel').hidden &&
        (name !== 'updates' || (get('updateVersion').checkVisibility() &&
          status.checkVisibility() && status.getAttribute('role') === 'status' &&
          /Git 설치 확인/.test(status.innerText) &&
          updates.scrollWidth <= updates.clientWidth + 1 &&
          !get('gitAuto').checked && !get('gitNow').disabled &&
          [/카탈로그.*허용.*자동.*적용/, /폴더.*수동.*같은.*경로.*복사/, /Git.*커밋/,
            /저장소 이동.*권한 증가.*재승인/, /실패.*Orca.*오류.*승인 요청.*설치 원본/]
            .every(pattern => pattern.test(updates.innerText))));
    }, name));
  }
  await activate(page, 'closeSettings');
  assert.ok(await page.evaluate(() => !document.getElementById('settingsDialog').open &&
    document.getElementById('themeMode').value === 'dark' && window.calls.length===1 && window.calls[0].op==='gitUpdate'));
  assert.deepEqual(counts(), before);
});

test('Git 갱신은 다른 패널이 열려 있으면 보류하고 단독 실행에서만 제출한다',async t=>{
  const store=sourceStore();
  const page=await panel(t,480,840,store);
  await ready(page);
  await activate(page,'settings');
  await activate(page,'updatesTab');
  await page.waitForFunction(()=>!document.getElementById('gitNow').disabled);
  await page.evaluate(async()=>{
    let entered;
    const started=new Promise(resolve=>{entered=resolve;});
    const shared=navigator.locks.request('kor-fresh.database.panels',{mode:'shared'},()=>new Promise(resolve=>{
      window.releaseOther=()=>{resolve();return shared;};
      entered();
    }));
    await started;
  });
  await activate(page,'gitNow');
  await page.waitForFunction(()=>document.getElementById('updateStatus').textContent.includes('사용 중'));
  assert.equal((await calls(page)).length,1);
  await page.evaluate(()=>window.releaseOther());
  await page.waitForFunction(async()=> (await navigator.locks.query()).held.some(lock=>lock.name==='kor-fresh.database.panels'));
  await activate(page,'gitNow');
  await page.waitForFunction(()=>document.getElementById('updateStatus').textContent.includes('설치 요청 접수'));
  assert.equal((await calls(page)).length,2);
});

test('패널 테마 시스템 추종 수동 고정과 작업 유지', async t => {
  const store = sourceStore();
  const page = await storedPanel(t, store);
  await openFixture(page);
  await ready(page);
  await editSetting(page, 'sql', 'SELECT 12;');
  await page.evaluate(() => {
    const sql = document.getElementById('sql');
    sql.setSelectionRange(2, 6);
    window.work = () => JSON.stringify([sql.value, sql.selectionStart, sql.selectionEnd,
      document.getElementById('tabs').innerHTML, window.calls.length]);
    window.prior = window.work();
  });
  await activate(page, 'settings');
  const colors = () => page.evaluate(() => {
    const style = selector => getComputedStyle(document.querySelector(selector));
    return [style('#editor').backgroundColor, style('.db-highlight').color,
      style('.db-highlight span').color, style('#sql').caretColor, style('#settingsDialog').backgroundColor];
  });
  const host = colorScheme => page.evaluate(colorScheme => window.themeChanged({ colorScheme }), colorScheme);
  assert.equal(await page.locator('#themeMode').inputValue(), 'system');
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.waitForSelector('html[data-db-theme=dark]');
  const dark = await colors();
  await page.emulateMedia({ colorScheme: 'light' });
  await page.waitForSelector('html[data-db-theme=light]');
  const light = await colors();
  assert.ok(light.every((value, i) => value !== dark[i]));
  await host('dark');
  assert.deepEqual(await colors(), dark);
  await editSetting(page, 'themeMode', 'light');
  await host('dark');
  assert.deepEqual(await colors(), light);
  await editSetting(page, 'themeMode', 'dark');
  await host('light');
  assert.deepEqual(await colors(), dark);
  await editSetting(page, 'themeMode', 'system');
  assert.deepEqual(await colors(), light);
  await activate(page, 'closeSettings');
  assert.ok(await page.evaluate(() => window.work() === window.prior));
  await activate(page, 'editSource');
  await rename(page, 'edited');
  await host('dark');
  assert.ok(await page.evaluate(() => document.getElementById('sources').open &&
    document.getElementById('sourceName').value === 'edited' && document.documentElement.dataset.dbTheme === 'dark'));
  assertSavedFixture(store);
});

test('패널 테마 재생성 복원과 저장 실패', async t => {
  const store = sourceStore();
  const first = await storedPanel(t, store);
  await activate(first, 'settings');
  await editSetting(first, 'themeMode', 'dark');
  await first.waitForFunction(() => document.documentElement.dataset.dbTheme === 'dark');
  await first.evaluate(() => new Promise(requestAnimationFrame));
  assert.equal(store.theme, 'dark');
  await first.close();
  const page = await storedPanel(t, store);
  await page.waitForFunction(() => document.getElementById('themeMode').value === 'dark');
  await activate(page, 'settings');
  store.themeFail = true;
  await editSetting(page, 'themeMode', 'light');
  await page.waitForFunction(() => document.getElementById('themeStatus').textContent.includes('저장하지 못'));
  assert.ok(await page.evaluate(() => {
    const brightness = rgb => {
      const [r, g, b] = rgb.match(/\d+/g).map(Number).map(v => v / 255)
        .map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const fg = brightness(getComputedStyle(document.getElementById('themeStatus')).color);
    const bg = brightness(getComputedStyle(document.getElementById('settingsDialog')).backgroundColor);
    return document.documentElement.dataset.dbTheme === 'light' && (bg + 0.05) / (fg + 0.05) >= 4.5;
  }));
  assert.ok(store.theme === 'dark' && store.safe && !store.writes && store.themeWrites === 2);
});


