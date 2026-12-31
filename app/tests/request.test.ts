import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { OrcaWorkerApi, PanelRequestContext } from 'orca/worker';
import { connectionErrorCodes, connectionErrorStages, type ConnectionInfo, type RemoteConnection } from '../src/protocol.ts';
import { DatabaseService } from '../src/utils/database.ts';
import { remoteJob } from '../src/utils/remote-job.ts';
import { isDeepStrictEqual } from 'node:util';
import activate, { deactivate } from '../src/worker.ts';

const remote: RemoteConnection = { engine: 'mariadb', host: 'mock.invalid', port: 3306, user: 'fixture', password: '', tls: true };
const named = { ...remote, database: 'fixture' };
const probe = 'database.testConnection';
const connect = 'database.connect';
const scope = (sourceId: string = randomUUID()) => ({ documentId: randomUUID(), sourceId });

function registerWorker(t: TestContext, services: Partial<Pick<OrcaWorkerApi, 'secrets' | 'storage'>> = {}) {
  const context: PanelRequestContext = { panel: { id: 'p', surface: 'panel', contributionId: 'database' }, signal: new AbortController().signal };
  const handlers = new Map<string, (input: unknown, context: PanelRequestContext) => unknown>();
  activate({ ...services, panels: { handle: handlers.set.bind(handlers) } } as unknown as OrcaWorkerApi);
  t.after(deactivate);
  async function invoke(name: string, input: unknown) {
    const handler = handlers.get(name);
    assert.ok(handler);
    return handler(input, context);
  }
  return { context, invoke };
}

function register(t: TestContext, services?: Parameters<typeof registerWorker>[1]) {
  const service = DatabaseService.prototype as unknown as {
    loadDatabases: DatabaseService['loadDatabases'];
    loadTables: DatabaseService['loadTables'];
  };
  const databases = t.mock.method(service, 'loadDatabases', async () => ({ ok: true as const, databases: ['fixture'] }));
  const tables = t.mock.method(service, 'loadTables', async () => []);
  return { ...registerWorker(t, services), databases, tables };
}

// 신뢰하는 Orca 설치본의 app.asar.unpacked/out/shared 경로를 지정한다.
const shared = process.env.ORCA_TEST_SDK_SHARED;
const sdkOptions = { skip: shared ? false : 'ORCA_TEST_SDK_SHARED 미지정' };
function sdkRequest({ context, invoke }: ReturnType<typeof registerWorker>) {
  const require = createRequire(import.meta.url);
  const { PluginDevRequestParams: rpc } = require(join(shared!, 'rpc-contract/plugins/plugins-params.js'));
  const { pluginWorkerPanelRequestParamsSchema: bridge } = require(join(shared!, 'plugins/workers/plugin-panel-bridge-protocol.js'));
  let invoked = 0;
  async function request(name: string, input: unknown) {
    // JSON 왕복으로 undefined가 사라지기 전에 실제 RPC 스키마를 적용한다.
    const checked = rpc.safeParse({ path: process.cwd(), name, input });
    if (!checked.success) throw checked.error;
    const message = bridge.parse({ name, input: checked.data.input, panel: context.panel });
    invoked++;
    return invoke(message.name, message.input);
  }
  return { request, bridge, count: () => invoked };
}

test('Orca 원본 요청 검증과 워커 등록 경계에서 연결 테스트 후 DB를 선택한다', sdkOptions, async t => {
  const worker = register(t);
  const { context, databases, tables } = worker;
  const { request, bridge, count } = sdkRequest(worker);
  for (const name of [probe, connect]) {
    for (const input of [{ path: '', remote: { ...named, ca: undefined } }, { path: '', remote: undefined }]) {
      assert.equal(bridge.safeParse({ name, input, panel: context.panel }).success, true);
      await assert.rejects(request(name, input), (error: any) =>
        error.issues[0].path.join('.') === 'input' && error.issues[0].message === 'Invalid input');
    }
  }
  assert.equal(count(), 0);
  for (const name of [probe, connect]) {
    for (const patch of [{ port: 0 }, { database: 1 }, { host: 'mysql://mock.invalid' }, { tls: null }, { verifyCertificate: 'false' }]) {
      await assert.rejects(request(name, { path: '', remote: { ...named, ...patch } }));
    }
  }
  assert.equal(count(), 10);
  for (const name of [probe, connect]) {
    await assert.rejects(request(name, { path: '', remote: named, readOnly: 'false' }));
  }
  assert.equal(count(), 12);
  assert.equal(databases.mock.callCount(), 0);
  assert.equal(tables.mock.callCount(), 0);
  assert.deepEqual(await request(probe, { path: '' }), { ok: true });
  for (const config of [named, { ...remote, database: '', verifyCertificate: false }, remote]) {
    const result = await request(probe, { path: '', remote: config }) as { databases: string[] };
    assert.deepEqual(result, { ok: true, databases: ['fixture'] });
    const call = databases.mock.calls.at(-1);
    assert.ok(call);
    const tested = call.arguments[0];
    assert.ok(tested);
    assert.equal(tested.database ?? '', config.database ?? '');
    assert.equal(tested.verifyCertificate, config.verifyCertificate ?? true);
    const selected = config === remote ? { ...remote, database: result.databases[0] } : config;
    await request(connect, { path: '', remote: selected });
    assert.equal(tables.mock.calls.at(-1)!.arguments[1]?.database ?? '', selected.database ?? '');
    assert.equal(tables.mock.calls.at(-1)!.arguments[1]?.verifyCertificate, selected.verifyCertificate ?? true);
  }
  await request(connect, { path: '', remote });
  assert.equal(tables.mock.calls.at(-1)!.arguments[1]?.database, undefined);
  assert.equal(databases.mock.callCount(), 3);
  assert.equal(tables.mock.callCount(), 5);
});

// 자식에서 실행할 함수로, 실제 드라이버를 불러오지 않는다.
function driverFixture(code: string | number) {
  const metadata = code === 'CATALOG' || code === 'LIST_DENIED' || code === 'MISSING' || code === 'LARGE' ||
    (typeof code === 'number' && [1044, 1142, 1064, 1271].includes(code));
  const error = Object.assign(Error('synthetic-marker AUTH_DENIED'), {
    ...(typeof code === 'number' ? { errno: code } : { code }), stage: 'DRIVER_LOAD',
  });
  if (code === 'MODULE_NOT_FOUND') throw error;
  class Client {
    on() {}
    async end() {}
    destroy() {}
    async connect(callback?: (error: Error | null) => void) {
      if (callback) callback(metadata ? null : error);
      else throw error;
    }
    promise() { return { execute: async (sql: string) => {
      if (code === 'CATALOG') {
        if (sql === 'SHOW CREATE TABLE `fixture`.`fixture_table_799`') return [[{ 'Create Table': 'fixture-ddl' }]];
        if (sql.includes('information_schema.TABLES')) return [Array.from({ length: 800 }, (_, i) =>
          ({ schema: 'fixture', name: 'fixture_table_' + i, kind: 'table' }))];
      }
      if (code === 'MISSING') return [[{ schema: 'fixture', kind: 'table' }]];
      if (code === 'LARGE') return [Array.from({ length: 1001 }, (_, i) => ({ schema: 'fixture', name: String(i), kind: 'procedure' }))];
      throw error;
    } }; }
  }
  return { Client, createConnection: () => new Client() };
}

function guardLogs(t: TestContext) {
  let logged = false;
  for (const method of ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const) {
    t.mock.method(console, method, () => { logged = true; });
  }
  t.after(() => assert.equal(logged, false, '연결 진단 중 콘솔 출력 발생'));
}

function credentialFixture(t: TestContext) {
  guardLogs(t);
  const first = randomUUID();
  const second = randomUUID();
  const vault = new Map<string, string>();
  const ordinary = new Map<string, Awaited<ReturnType<OrcaWorkerApi['storage']['get']>>>();
  const faults = new Set<string>();
  // 비교 실패 시에도 모의 비밀번호나 응답 원문을 단언 메시지에 포함하지 않는다.
  let exposed = false;
  function inspect(value: unknown) {
    const json = JSON.stringify(value) ?? '';
    if (json.includes(first) || json.includes(second)) exposed = true;
  }
  function check(method: string, key: string) {
    inspect(key);
    if (faults.has(method)) throw Error(first);
  }
  const worker = register(t, {
    secrets: {
      async get(key) { check('get', key); return vault.get(key) ?? null; },
      async set(key, value) { check('set', key); vault.set(key, value); },
      async delete(key) { check('delete', key); vault.delete(key); },
    },
    storage: {
      async get(key) { inspect(key); return structuredClone(ordinary.get(key) ?? null); },
      async set(key, value) { inspect([key, value]); ordinary.set(key, structuredClone(value)); },
      async delete(key) { inspect(key); ordinary.delete(key); },
      async keys() { return [...ordinary.keys()]; },
      onDidChange() { return { dispose() {} }; },
    },
  });
  const invoke = shared ? sdkRequest(worker).request : worker.invoke;
  async function request(name: string, input: unknown) {
    try {
      const response = await invoke(name, input);
      inspect(response);
      return response;
    } catch (error) {
      inspect(error instanceof Error ? [error.message, error.stack] : error);
      return null;
    }
  }
  t.after(() => {
    inspect([...ordinary]);
    vault.clear();
    ordinary.clear();
    assert.equal(exposed, false, '합성 비밀번호 노출');
  });
  return { ...worker, request, first, second, faults, vault, ordinary };
}

const saveCredential = 'database.saveCredential';
const removeCredential = 'database.removeCredential';

test('워커와 패널 재생성 후 별도 보안 저장소 인스턴스로 동일 대상만 다시 연결한다', async t => {
  const { request, first, second, vault, tables, databases } = credentialFixture(t);
  const ca = randomUUID();
  const targets = [
    { ...remote, tls: false, database: '' },
    { ...named, verifyCertificate: false },
    { ...named, verifyCertificate: true, ca },
  ];
  const references = [];
  const passwords = [first, second, first];
  for (const [i, target] of targets.entries()) {
    const sourceId = randomUUID();
    const saved = await request(saveCredential, {
      sourceId, readOnly: true, remote: { ...target, password: passwords[i] },
    }) as { ok: boolean; credentialRef: string };
    assert.ok(saved?.ok && saved.credentialRef);
    references.push({ sourceId, credentialRef: saved.credentialRef });
  }
  // 플러그인 단위의 저장 결과만 복제하고 기존 워커와 저장소를 비운다.
  deactivate();
  const restored = structuredClone(vault);
  vault.clear();
  t.after(() => restored.clear());
  const reopened = registerWorker(t, { secrets: {
    async get(key) { return restored.get(key) ?? null; },
    async set() { throw Error('재열기 중 저장 금지'); },
    async delete() { throw Error('재열기 중 삭제 금지'); },
  } });
  reopened.context.panel.id = randomUUID();
  const invoke = shared ? sdkRequest(reopened).request : reopened.invoke;
  const call = async (name: string, input: unknown) => {
    const result = await invoke(name, input).catch(() => null);
    const serialized = JSON.stringify(result) ?? '';
    assert.ok(!passwords.some(password => serialized.includes(password)) && !serialized.includes(ca));
    return result;
  };
  const invalid = { ok: false, code: 'CREDENTIAL_INVALID' };
  for (const [i, reference] of structuredClone(references).entries()) {
    // 빈 DB명은 생략하고 구버전 검증 기본값은 명시적으로 복원한다.
    const target = i === 0 ? { ...remote, tls: false, verifyCertificate: true } : targets[i];
    const input = { ...reference, source: scope(reference.sourceId), path: '', readOnly: true, remote: target };
    const changed = { ...input, remote: { ...target, host: 'other.invalid' } };
    assert.ok(isDeepStrictEqual(await call(connect, changed), invalid));
    if (target.ca) assert.ok(isDeepStrictEqual(await call(probe, { ...input, remote: named }), invalid));
    assert.ok(isDeepStrictEqual(await call(probe, input), { ok: true, databases: ['fixture'] }));
    assert.ok((await call(connect, input) as ConnectionInfo)?.id);
    assert.ok(databases.mock.calls.at(-1)?.arguments[0]?.password === passwords[i]);
    assert.ok(tables.mock.calls.at(-1)?.arguments[1]?.password === passwords[i]);
  }
  assert.equal(databases.mock.callCount(), targets.length);
  assert.equal(tables.mock.callCount(), targets.length);
});

test('비밀번호 참조 교체와 삭제는 다른 참조를 훼손하지 않는다', async t => {
  const { request, first, second, databases, tables, vault, ordinary } = credentialFixture(t);
  const sourceId = randomUUID();
  const target = { sourceId, readOnly: false, remote: named };
  const save = async (password: string) => {
    const saved = await request(saveCredential, { ...target, remote: { ...named, password } }) as { ok: boolean; credentialRef: string };
    assert.ok(saved?.ok && typeof saved.credentialRef === 'string' && !!saved.credentialRef);
    assert.ok(/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(saved.credentialRef));
    assert.ok(isDeepStrictEqual(saved, { ok: true, credentialRef: saved.credentialRef }));
    return saved.credentialRef;
  };
  const initial = await save(first);
  assert.equal(vault.size, 1);
  assert.equal(ordinary.size, 0);
  const use = (credentialRef: string) => ({ ...target, source: scope(sourceId), path: '', credentialRef });
  assert.ok(isDeepStrictEqual(await request(probe, use(initial)), { ok: true, databases: ['fixture'] }));
  assert.ok(databases.mock.calls.at(-1)?.arguments[0]?.password === first);
  // 프로필 저장 실패 후 새 참조만 정리하는 순서를 모의한다.
  const abandoned = await save(second);
  assert.ok(isDeepStrictEqual(await request(removeCredential, { sourceId, credentialRef: abandoned }), { ok: true }));
  assert.ok(isDeepStrictEqual(await request(probe, use(initial)), { ok: true, databases: ['fixture'] }));
  assert.ok(databases.mock.calls.at(-1)?.arguments[0]?.password === first);
  const replacement = await save(second);
  assert.ok(initial !== replacement);
  assert.ok(isDeepStrictEqual(await request(removeCredential, { sourceId: randomUUID(), credentialRef: initial }),
    { ok: false, code: 'CREDENTIAL_INVALID' }));
  assert.ok(isDeepStrictEqual(await request(removeCredential, { sourceId, credentialRef: initial }), { ok: true }));
  assert.ok(isDeepStrictEqual(await request(probe, use(initial)), { ok: false, code: 'CREDENTIAL_NOT_FOUND' }));
  const info = await request(connect, use(replacement)) as ConnectionInfo;
  assert.ok(info?.id && tables.mock.calls.at(-1)?.arguments[1]?.password === second);
  const service = tables.mock.calls.at(-1)?.this as DatabaseService;
  const ticket = await request('database.prepareWrite', { connectionId: info.id, sql: 'DELETE FROM fixture' });
  assert.ok(ticket && service['sessions'].get('p')?.ticket);
  assert.ok(isDeepStrictEqual(await request(removeCredential, { sourceId, credentialRef: replacement }), { ok: true }));
  assert.equal(service['sessions'].size, 0);
  assert.ok(isDeepStrictEqual(await request(connect, use(replacement)), { ok: false, code: 'CREDENTIAL_NOT_FOUND' }));
  assert.equal(vault.size, 0);
  assert.equal(databases.mock.callCount(), 2);
  assert.equal(tables.mock.callCount(), 1);
});

test('저장한 대상과 일치하지 않는 참조는 연결과 테스트에 사용할 수 없다', async t => {
  const { request, first, databases, tables } = credentialFixture(t);
  const sourceId = randomUUID();
  const target = { ...named, ca: '합성\r\n' + randomUUID(), verifyCertificate: true };
  const saved = await request(saveCredential, {
    sourceId, readOnly: true, remote: { ...target, password: first },
  }) as { credentialRef: string };
  assert.ok(saved?.credentialRef);
  const input = { sourceId, source: scope(sourceId), credentialRef: saved.credentialRef, path: '', readOnly: true, remote: target };
  const invalid = { ok: false, code: 'CREDENTIAL_INVALID' };
  assert.ok(isDeepStrictEqual(await request(saveCredential, { sourceId, readOnly: true, remote: target }), invalid));
  const patches = [
    { engine: 'mysql' }, { host: 'other.invalid' }, { port: 3307 }, { user: 'other' },
    { database: 'other' }, { database: '' }, { tls: false }, { verifyCertificate: false },
    { ca: randomUUID() }, { ca: target.ca.replace('\r\n', '\n') }, { password: first },
  ];
  for (const name of [probe, connect]) {
    assert.ok(isDeepStrictEqual(await request(name, { ...input, remote: named }), invalid));
    for (const partial of [{ sourceId }, { credentialRef: saved.credentialRef }]) {
      assert.ok(isDeepStrictEqual(await request(name, { path: '', source: scope(sourceId), remote: target, readOnly: true, ...partial }), invalid));
    }
    for (const change of [{ sourceId: randomUUID() }, { sourceId: 'invalid' }, { readOnly: false }, { path: 'unexpected' },
      { credentialRef: 'invalid' }, ...patches.map(patch => ({ remote: { ...target, ...patch } }))]) {
      assert.ok(isDeepStrictEqual(await request(name, { ...input, ...change }), invalid));
    }
  }
  assert.equal(databases.mock.callCount() + tables.mock.callCount(), 0);
  assert.ok(isDeepStrictEqual(await request(probe, input), { ok: true, databases: ['fixture'] }));
  assert.ok(databases.mock.calls.at(-1)?.arguments[0]?.password === first);
});

test('보안 저장소 장애는 원문 없이 반환하고 저장된 비밀번호 없이 재시도하지 않는다', async t => {
  const { request, first, faults, databases, tables, vault, ordinary } = credentialFixture(t);
  const sourceId = randomUUID();
  const input = { sourceId, remote: { ...named, password: first }, readOnly: true };
  const failure = { ok: false, code: 'CREDENTIAL_STORAGE' };
  faults.add('set');
  assert.ok(isDeepStrictEqual(await request(saveCredential, input), failure));
  faults.clear();
  faults.add('get');
  assert.ok(isDeepStrictEqual(await request(saveCredential, input), failure));
  assert.equal(vault.size, 0);
  assert.equal(ordinary.size, 0);
  faults.clear();
  const saved = await request(saveCredential, input) as { credentialRef: string };
  assert.ok(saved?.credentialRef);
  const ref = { sourceId, credentialRef: saved.credentialRef };
  faults.add('get');
  for (const name of [probe, connect]) {
    assert.ok(isDeepStrictEqual(await request(name, { ...ref, source: scope(sourceId), path: '', remote: named, readOnly: true }), failure));
  }
  assert.equal(databases.mock.callCount() + tables.mock.callCount(), 0);
  faults.clear();
  faults.add('delete');
  assert.ok(isDeepStrictEqual(await request(removeCredential, ref), failure));
  assert.equal(vault.size, 1);
  faults.clear();
  assert.ok(isDeepStrictEqual(await request(removeCredential, ref), { ok: true }));
});

test('연결과 새로고침에서 800개 객체를 복원하고 마지막 객체의 정의를 조회한다', sdkOptions, async t => {
  guardLogs(t);
  const { request } = sdkRequest(registerWorker(t));
  const source = remoteJob.toString();
  t.mock.method(remoteJob as { toString(): string }, 'toString', () =>
    `input => (${source})(input, () => (${driverFixture.toString()})('CATALOG'))`);
  const info = await request(connect, { path: '', remote: named }) as ConnectionInfo;
  assert.ok(info?.tables?.length === 800);
  const { PLUGIN_PANEL_RESULT_MAX_BYTES } = createRequire(import.meta.url)(
    join(shared!, 'plugins/workers/plugin-panel-bridge-protocol.js'));
  const serialized = JSON.stringify(info);
  assert.ok(Buffer.byteLength(serialized) <= PLUGIN_PANEL_RESULT_MAX_BYTES);
  const received: ConnectionInfo = JSON.parse(serialized);
  const refresh = await request('database.refresh', { connectionId: received.id });
  assert.ok(isDeepStrictEqual(refresh, received));
  const last = received.tables[799];
  assert.ok(last.key === 'table:7:fixturefixture_table_799' && last.ddl === '' &&
    last.previewSql === 'SELECT * FROM `fixture`.`fixture_table_799` LIMIT 500;');
  const ddl = await request('database.describe', { connectionId: received.id, key: last.key });
  assert.ok(ddl === 'fixture-ddl');
});

test('자식 드라이버 오류는 두 RPC에서 허용된 진단 코드와 확인된 단계만 반환한다', sdkOptions, async t => {
  guardLogs(t);
  const connections = t.mock.method(DatabaseService.prototype, 'connect');
  const { request } = sdkRequest(registerWorker(t));
  // 기존 자식 실행·직렬화 경로는 유지하고 loadDriver 인자만 주입한다.
  const source = remoteJob.toString();
  let code: string | number = '';
  const injected = t.mock.method(remoteJob as { toString(): string }, 'toString', () =>
    `input => (${source})(input, () => (${driverFixture.toString()})(${JSON.stringify(code)}))`);
  const cases = [
    ['MODULE_NOT_FOUND', 'DRIVER_LOAD'], ['ENOTFOUND', 'DNS'], ['ECONNREFUSED', 'NETWORK'],
    ['ETIMEDOUT', 'TIMEOUT'], ['CERT_HAS_EXPIRED', 'TLS'], ['ER_ACCESS_DENIED_ERROR', 'AUTH_DENIED'],
    ['ER_DBACCESS_DENIED_ERROR', 'DB_PERMISSION'], ['ER_BAD_DB_ERROR', 'DB_NOT_FOUND'],
    ['UNRECOGNIZED', 'UNKNOWN'], ['28P01', 'AUTH_DENIED'], ['3D000', 'DB_NOT_FOUND'], ['42501', 'DB_PERMISSION'],
    [1040, 'CONNECTION_LIMIT'], [1129, 'HOST_BLOCKED'], [1130, 'HOST_NOT_ALLOWED'],
  ] as const;
  assert.ok(isDeepStrictEqual(new Set(connectionErrorCodes), new Set([...cases.map(([, value]) => value), 'CHILD_EXIT', 'INVALID_RESPONSE', 'SCHEMA_LIMIT', 'SCHEMA_QUERY'])));
  assert.ok(isDeepStrictEqual(new Set(connectionErrorStages), new Set(['DRIVER_LOAD', 'CONNECT', 'SCHEMA', 'CHILD_PROCESS'])));
  for (const [driverCode, expected] of cases) {
    code = driverCode;
    const config = typeof code === 'string' && code.length === 5 ? { ...remote, engine: 'postgres', port: 5432 } : named;
    for (const name of [probe, connect]) {
      const result = await request(name, { path: '', remote: config }).catch(() => null);
      // 비교 실패 시에도 실제 응답과 원본 오류를 출력하지 않는다.
      const stage = expected === 'UNKNOWN' ? { stage: 'CONNECT' } : {};
      assert.ok(isDeepStrictEqual(result, { ok: false, code: expected, ...stage }), name + ' ' + expected);
    }
  }
  code = 'LIST_DENIED';
  const result = await request(probe, { path: '', remote }).catch(() => null);
  assert.ok(isDeepStrictEqual(result, { ok: true, databases: [], databaseListUnavailable: true }));
  const schema = await request(connect, { path: '', remote: named }).catch(() => null);
  assert.ok(isDeepStrictEqual(schema, { ok: false, code: 'UNKNOWN', stage: 'SCHEMA' }));
  const failures = [[1044, 'DB_PERMISSION'], [1142, 'DB_PERMISSION'], [1064, 'SCHEMA_QUERY'],
    [1271, 'SCHEMA_QUERY'], ['MISSING', 'INVALID_RESPONSE'], ['LARGE', 'SCHEMA_LIMIT']] as const;
  for (const [failure, expected] of failures) {
    code = failure;
    const result = await request(connect, { path: '', remote: named }).catch(() => null);
    assert.ok(isDeepStrictEqual(result, { ok: false, code: expected }), expected);
    const service = connections.mock.calls.at(-1)?.this as DatabaseService;
    assert.equal(service['sessions'].size, 0);
  }
  assert.equal(injected.mock.callCount(), cases.length * 2 + 2 + failures.length);
});

test('자식 종료와 응답 오류를 구분하고 실패 시 세션을 생성하지 않는다', sdkOptions, async t => {
  guardLogs(t);
  const { request } = sdkRequest(registerWorker(t));
  const connections = t.mock.method(DatabaseService.prototype, 'connect');
  let script = '';
  t.mock.method(remoteJob as { toString(): string }, 'toString', () => script);
  const marker = 'synthetic-private-marker';
  const invalid = { ok: false, code: 'INVALID_RESPONSE' };
  const unknown = { ok: false, code: 'UNKNOWN' };
  const cases = [
    ['비정상 종료', '', { ok: false, code: 'CHILD_EXIT' }, 7],
    ['빈 출력', '', invalid],
    ['잘린 JSON', '{', invalid],
    ['상태 누락', {}, invalid],
    ['상태 타입', { ok: 'true', value: [] }, invalid],
    ['성공값 누락', { ok: true }, invalid],
    ['객체 필드 오류', { ok: true, value: [{ name: marker, kind: 'table', ddl: 1 }] }, invalid],
    ['목록 항목 오류', { ok: true, value: { ok: true, databases: [null] } }, invalid],
    ['목록 플래그 오류', { ok: true, value: { ok: true, databases: [], databaseListUnavailable: 1 } }, invalid],
    ['응답에 원문 포함', { ok: true, value: { ok: true, databases: [], stack: marker } }, invalid],
    ['위조된 성공값', { ok: true, value: { ok: false, code: marker, stack: marker } }, invalid],
    ['실패 코드 누락', { ok: false }, unknown],
    ['코드 타입 오류', { ok: false, code: ['DNS'] }, unknown],
    ['미등록 코드와 단계', { ok: false, code: marker, stage: marker, error: marker, stack: marker }, unknown],
    ['미등록 단계', { ...unknown, stage: 'constructor' }, unknown],
    ['자식 처리 단계', { ...unknown, stage: 'CHILD_PROCESS' }, { ...unknown, stage: 'CHILD_PROCESS' }],
    ['드라이버 로드 단계', { ...unknown, stage: 'DRIVER_LOAD' }, { ...unknown, stage: 'DRIVER_LOAD' }],
    ['알려진 코드의 단계 제거', { ok: false, code: 'DNS', stage: 'CONNECT' }, { ok: false, code: 'DNS' }],
  ] as const;
  for (const [label, payload, expected, status = 0] of cases) {
    const data = typeof payload === 'string' ? payload : JSON.stringify(payload);
    // 실제 자식의 전용 응답 파이프에 합성 응답을 보내고 종료한다.
    script = `() => { require('node:fs').writeSync(1, ${JSON.stringify(data)}); process.exit(${status}); }`;
    for (const name of [probe, connect]) {
      const temporary = name === connect ? { temporary: { ...scope(), generation: 1, confirmed: true }, readOnly: true } : {};
      const result = await request(name, { path: '', remote: { ...named, password: marker }, ...temporary }).catch(() => null);
      assert.ok(isDeepStrictEqual(result, expected), name + ' ' + label);
      if (name === connect) {
        const service = connections.mock.calls.at(-1)?.this as DatabaseService;
        assert.equal(service['sessions'].size, 0, label);
      }
    }
  }
  assert.equal(connections.mock.callCount(), cases.length);
});

test('워커는 서비스 성공값의 필수 필드와 허용 필드를 다시 확인한다', sdkOptions, async t => {
  guardLogs(t);
  const { request } = sdkRequest(registerWorker(t));
  const valid = { id: 'id', label: 'label', demo: false, tables: [] };
  let response: unknown;
  t.mock.method(DatabaseService.prototype, 'connect', async () => response as typeof valid);
  t.mock.method(DatabaseService.prototype, 'testConnection', async () => response as { ok: true });
  for (const [name, values] of [
    [connect, [undefined, { ...valid, ok: true }, { ...valid, demo: 0 }, { ...valid, tables: [{}] }]],
    [probe, [undefined, { ok: true }, { ok: true, databases: [], error: 'synthetic-marker' }]],
  ] as const) {
    for (response of values) {
      const result = await request(name, { path: '', remote: named }).catch(() => null);
      assert.ok(isDeepStrictEqual(result, { ok: false, code: 'INVALID_RESPONSE' }), name);
    }
  }
});

test('쓰기 RPC는 연결 권한과 매번 새로 발급한 일회성 승인만 사용한다', async t => {
  const { invoke } = register(t);
  // 승인 검사를 통과한 실행도 외부 DB로 보내지 않는다.
  const runner = DatabaseService.prototype as unknown as { run: DatabaseService['run'] };
  const run = t.mock.method(runner, 'run', async () => ({
    columns: [], rows: [], elapsedMs: 0, truncated: false, changed: 1, readOnly: false,
  }));
  const open = async (options: object) => (await invoke(connect, { path: '', source: scope(), ...options }) as { id: string }).id;
  const prepare = async (connectionId: string) => (await invoke('database.prepareWrite', {
    connectionId, sql: 'DELETE FROM fixture', readOnly: false,
  }) as { token: string }).token;
  const commit = (token: string) => invoke('database.commitWrite', { token, readOnly: false, sql: 'DROP TABLE fixture' });
  for (const options of [{ remote: named }, { remote: named, readOnly: true }, { readOnly: false }]) {
    const id = await open(options);
    await assert.rejects(prepare(id), /읽기 전용/);
    await assert.rejects(commit('forged'), /읽기 전용/);
  }
  const writable = { remote: named, readOnly: false };
  const first = await open(writable);
  await assert.rejects(commit('forged'), /유효하지/);
  const stale = await prepare(first);
  await invoke('database.disconnect', undefined);
  const second = await open(writable);
  await assert.rejects(prepare(first));
  await assert.rejects(commit(stale), /유효하지/);
  assert.equal(run.mock.callCount(), 0);
  const token = await prepare(second);
  await commit(token);
  await assert.rejects(commit(token), /유효하지/);
  assert.equal(run.mock.callCount(), 1);
  assert.equal(run.mock.calls[0].arguments[1], 'DELETE FROM fixture');
});
