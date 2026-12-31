import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { credentialBindingText } from '../src/protocol.ts';
import { test, type TestContext } from 'node:test';
import type { OrcaWorkerApi, PanelRequestContext } from 'orca/worker';
import type { ConnectionInfo, ConnectionInput, ConnectionFailure, RemoteConnection, Table, TemporarySource } from '../src/protocol.ts';
import { ConnectionJobError, DatabaseService } from '../src/utils/database.ts';
import { sourceKey, TemporaryCredentials } from '../src/utils/temporary.ts';
import activate, { deactivate } from '../src/worker.ts';

type Reply = ConnectionInfo | ConnectionFailure;
type Load = (path: string, remote: RemoteConnection | undefined, signal: AbortSignal) => Promise<Table[]>;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const source = (documentId: string = randomUUID()): TemporarySource => ({ documentId, sourceId: randomUUID() });
const login = (id: TemporarySource, readOnly = false) => ({
  path: '', readOnly,
  remote: { engine: 'mariadb' as const, host: 'mock.invalid', port: 3306, user: 'test',
    password: randomUUID(), database: randomUUID(), tls: true, verifyCertificate: true, ca: String(randomUUID()) },
  temporary: { ...id, generation: 1, confirmed: true as const },
});
type Login = ReturnType<typeof login>;

function retry(input: Login, handle: string) {
  return { ...input, remote: { ...input.remote, password: '' }, temporary: { ...input.temporary, handle } };
}

function success(value: Reply) {
  assert.ok('id' in value && value.temporaryHandle && uuid.test(value.temporaryHandle));
  return { id: value.id, handle: value.temporaryHandle };
}

function failure(value: Reply, code: ConnectionFailure['code']) {
  assert.ok('code' in value && value.ok === false);
  assert.equal(value.code, code);
}

function setup(t: TestContext) {
  const handlers = new Map<string, (input: unknown, context: PanelRequestContext) => unknown>();
  const secrets = new Map<string, string>();
  let writes = 0, queries = 0, logs = 0, loads = 0;
  const api = {
    panels: { handle(name: string, fn: (input: unknown, context: PanelRequestContext) => unknown) {
      handlers.set(name, fn); return { dispose() {} };
    } },
    secrets: {
      async get(key: string) { return secrets.get(key) ?? null; },
      async set(key: string, value: string) { writes++; secrets.set(key, value); await hooks.afterSet(); },
      async delete(key: string) { writes++; secrets.delete(key); },
    },
    storage: { async set() { writes++; throw Error(); } },
    log() { logs++; },
  } as unknown as OrcaWorkerApi;
  const db = DatabaseService.prototype as unknown as { loadTables: Load; loadDatabases(): Promise<unknown>; run(): Promise<unknown> };
  const hooks = {
    load: (async (_, remote) => remote ? [{ name: remote.database!, ddl: '', kind: 'table' }] : []) as Load,
    expectedWrites: 0, expectedQueries: 0, duringQuery: async () => {}, afterSet: async () => {},
    databases: async () => ({ ok: true, databases: [] }),
  };
  // 실제 세션 관리를 유지하고 드라이버 및 SQL 실행 경계만 대체한다.
  t.mock.method(db, 'loadTables', (...args: Parameters<Load>) => { loads++; return hooks.load(...args); });
  t.mock.method(db, 'loadDatabases', () => hooks.databases());
  t.mock.method(db, 'run', async (session: { info: ConnectionInfo; job?: object }) => {
    queries++;
    session.job = {};
    try {
      await hooks.duringQuery();
      return { rows: [[session.info.tables[0]?.name]] };
    } finally { delete session.job; }
  });
  for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) t.mock.method(console, method, () => { logs++; });
  activate(api);
  t.after(() => {
    deactivate();
    assert.equal(queries, hooks.expectedQueries);
    assert.equal(writes, hooks.expectedWrites);
    assert.equal(logs, 0);
  });
  assert.equal(handlers.size, 16);
  const call = async (name: string, input: unknown = {}, id = 'main') => handlers.get('database.' + name)!(input, {
    panel: { id, surface: 'panel', contributionId: 'database' }, signal: new AbortController().signal,
  });
  const connect = async (input: ConnectionInput, panel?: string) => {
    const result = await call('connect', input, panel) as Reply;
    if (input.remote?.password) assert.ok(!JSON.stringify(result).includes(input.remote.password));
    return result;
  };
  const current = async (connectionId: string, panel?: string) => call('isCurrent', { connectionId }, panel);
  const query = async (connectionId: string) => call('query', { connectionId, sql: 'SELECT 1' });
  const prepare = async (connectionId: string) => await call('prepareWrite', { connectionId, sql: 'DELETE FROM example' }) as { token: string };
  return { call, connect, current, query, prepare, hooks, loads: () => loads, savedCount: () => secrets.size,
    store: api.secrets, restart() { deactivate(); handlers.clear(); activate(api); } };
}

for (const kind of ['저장 참조', 'SQLite']) {
  test('공개 연결의 문서·소스 UUID 검증 및 정상 경로 · ' + kind, async t => {
    const f = setup(t);
    const id = source();
    const input: ConnectionInput = { path: '', source: id };
    if (kind === '저장 참조') {
      const { remote, readOnly } = login(id);
      const saved = await f.call('saveCredential', { sourceId: id.sourceId, remote, readOnly }) as { ok: boolean; credentialRef: string };
      assert.ok(saved.ok);
      f.hooks.expectedWrites = 1;
      Object.assign(input, { sourceId: id.sourceId, credentialRef: saved.credentialRef, remote: { ...remote, password: '' }, readOnly });
    }
    for (const invalid of [undefined, {}, { sourceId: id.sourceId }, { documentId: id.documentId },
      { ...id, sourceId: 'invalid' }, { ...id, documentId: 'invalid' }, { ...id, documentId: null }]) {
      failure(await f.call('connect', { ...input, source: invalid }) as Reply, 'CREDENTIAL_INVALID');
    }
    if (kind === '저장 참조') failure(await f.connect({ ...input, sourceId: randomUUID() }), 'CREDENTIAL_INVALID');
    assert.equal(f.loads(), 0);
    const result = await f.connect(input);
    assert.ok('id' in result && !result.temporaryHandle && await f.current(result.id));
    assert.equal(f.loads(), 1);
  });
}

test('공개 연결의 미저장 암호는 임시 로그인 없이 세션을 만들지 않는다', async t => {
  const f = setup(t);
  const id = source();
  const a = login(id);
  const { remote, readOnly } = a;
  for (const scope of [undefined, id]) {
    failure(await f.connect({ path: '', remote, readOnly, source: scope }), 'CREDENTIAL_INVALID');
  }
  assert.equal(f.loads(), 0);
  const first = success(await f.connect(a));
  assert.equal(await f.current(first.id), true);
  assert.equal(f.loads(), 1);
});

test('공개 연결 테스트 중 패널 취소는 원본 연결만 유지하고 이전 쓰기 승인을 폐기한다', async t => {
  const f = setup(t);
  const a = login(source());
  const first = success(await f.connect(a));
  const ticket = await f.prepare(first.id);
  let entered!: () => void, finish!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const wait = new Promise<void>(resolve => { finish = resolve; });
  f.hooks.databases = async () => { entered(); await wait; return { ok: true, databases: [] }; };
  const pending = f.call('testConnection', { path: '', remote: a.remote, readOnly: true }).then(() => false, () => true);
  await Promise.race([started, pending.then(() => assert.fail('연결 테스트 진입 실패'))]);
  await f.call('cancel');
  finish();
  assert.ok(await pending);
  assert.equal(await f.current(first.id), true);
  await assert.rejects(f.call('commitWrite', { token: ticket.token }));
  assert.ok((await f.prepare(first.id)).token !== ticket.token);
});

test('임시 로그인 왕복은 명시 요청마다 핸들을 교체하고 이전 결과와 승인을 분리한다', async t => {
  const f = setup(t);
  const a = login(source()), b = login(source(a.temporary.documentId));
  const resultFor = async (id: string, input: Login) => {
    f.hooks.expectedQueries++;
    f.hooks.duringQuery = async () => { assert.equal(await f.current(id), false); };
    const result = await f.query(id) as { rows: string[][] };
    assert.equal(await f.current(id), true);
    assert.ok(result.rows[0][0] === input.remote.database);
  };
  const one = success(await f.connect(a));
  await resultFor(one.id, a);
  const ticket = await f.prepare(one.id);
  const two = success(await f.connect(b));
  await resultFor(two.id, b);
  assert.equal(await f.current(one.id), false);
  await assert.rejects(f.query(one.id));
  await assert.rejects(f.call('commitWrite', ticket));
  const load = f.hooks.load;
  f.hooks.load = async (...args) => {
    assert.ok(args[1]?.password === a.remote.password);
    return load(...args);
  };
  const reply = await f.connect(retry(a, one.handle));
  const back = success(reply);
  await resultFor(back.id, a);
  assert.ok(back.handle !== one.handle && back.id !== one.id);
  assert.ok('tables' in reply && reply.tables.length === 1 && reply.tables[0].name === a.remote.database);
  assert.ok(!JSON.stringify(reply).includes(a.remote.password));
  assert.equal(await f.current(two.id), false);
  assert.equal(await f.current(back.id, 'other'), false);
  await assert.rejects(f.query(two.id));
  failure(await f.connect(retry(a, one.handle)), 'CREDENTIAL_NOT_FOUND');
  assert.equal(f.loads(), 3);
});

test('임시 로그인 다른 문서의 핸들은 인증 전에 거부한다', async t => {
  const f = setup(t);
  const a = login(source());
  const saved = success(await f.connect(a));
  const input = retry(a, saved.handle);
  input.temporary.documentId = randomUUID();
  const reply = await f.connect(input);
  assert.equal(f.loads(), 1);
  failure(reply, 'CREDENTIAL_NOT_FOUND');
});

test('임시 로그인 패널·소스·명시 동의·세대·대상·권한·TLS·CA를 검증한다', async t => {
  const f = setup(t);
  for (const field of ['panel','source','confirmed','generation','database','user','host','port','engine','readOnly','tls','verifyCertificate','ca','password']) {
    const a = login(source());
    const saved = success(await f.connect(a));
    const input = retry(a, saved.handle);
    success(await f.connect(login(source(a.temporary.documentId))));
    const before = f.loads();
    switch (field) {
      case 'source': input.temporary.sourceId = randomUUID(); break;
      case 'confirmed': Reflect.deleteProperty(input.temporary, 'confirmed'); break;
      case 'generation': input.temporary.generation++; break;
      case 'readOnly': input.readOnly = true; break;
      case 'tls': input.remote.tls = false; break;
      case 'verifyCertificate': input.remote.verifyCertificate = false; break;
      case 'port': input.remote.port++; break;
      case 'engine': Object.assign(input.remote, { engine: 'mysql' }); break;
      case 'panel': break;
      default: Object.assign(input.remote, { [field]: randomUUID() });
    }
    const reply = await f.connect(input, field === 'panel' ? 'other' : 'main');
    assert.equal(f.loads(), before);
    if (field === 'panel' || field === 'source') failure(reply, 'CREDENTIAL_NOT_FOUND');
    else failure(reply, 'CREDENTIAL_INVALID');
    if (!['panel','source','confirmed','password'].includes(field)) {
      assert.equal(await f.current(saved.id), false);
      failure(await f.connect(retry(a, saved.handle)), 'CREDENTIAL_NOT_FOUND');
    }
    await f.call('disconnect');
  }
});

for (const field of ['readOnly', 'tls', 'ca', 'generation', 'database']) {
  test('임시 로그인 활성 원본 변경 시 기존 세션과 핸들을 폐기한다 · ' + field, async t => {
    const f = setup(t);
    const a = login(source());
    const first = success(await f.connect(a));
    const ticket = await f.prepare(first.id);
    const input = retry(a, first.handle);
    if (field === 'readOnly') input.readOnly = true;
    else if (field === 'tls') input.remote.tls = false;
    else if (field === 'generation') input.temporary.generation++;
    else Object.assign(input.remote, { [field]: randomUUID() });
    const rejected = await f.connect(input);
    assert.equal(await f.current(first.id), false);
    await assert.rejects(f.call('commitWrite', ticket));
    failure(await f.connect(retry(a, first.handle)), 'CREDENTIAL_NOT_FOUND');
    assert.equal(f.loads(), 1);
    failure(rejected, 'CREDENTIAL_INVALID');
  });
}

for (const mode of ['실패', '취소', '후보 삭제', '전체 해제', '성공']) {
  test('임시 로그인 전환 중 실행과 승인을 차단한다 · ' + mode, async t => {
    const f = setup(t);
    const load = f.hooks.load;
    for (const policy of ['권한', 'TLS', 'CA']) for (const reverse of [false, true]) {
      const a = login(source(), policy === '권한' && reverse);
      const b = login(source(a.temporary.documentId), policy === '권한' && !reverse);
      if (policy === 'TLS') {
        a.remote.tls = !reverse;
        b.remote.tls = reverse;
      }
      if (policy !== 'CA') b.remote.ca = a.remote.ca;
      else (reverse ? a : b).remote.ca = '';
      const first = success(await f.connect(a));
      const ticket = !a.readOnly ? await f.prepare(first.id) : undefined;
      let entered!: () => void, finish!: () => void;
      const started = new Promise<void>(resolve => { entered = resolve; });
      const wait = new Promise<void>(resolve => { finish = resolve; });
      f.hooks.load = async (...args) => {
        entered();
        await wait;
        if (mode === '실패') throw new ConnectionJobError('NETWORK');
        return load(...args);
      };
      const pending = f.connect(b).catch(() => undefined);
      await Promise.race([started, pending.then(() => assert.fail('후보 진입 실패'))]);
      assert.equal(await f.current(first.id), false);
      await assert.rejects(f.query(first.id));
      await assert.rejects(f.prepare(first.id));
      if (mode === '취소') await f.call('cancel');
      if (mode === '전체 해제') await f.call('disconnect');
      if (mode === '후보 삭제') await f.call('forgetTemporary', { documentId: b.temporary.documentId, sourceId: b.temporary.sourceId });
      finish();
      const result = await pending;
      f.hooks.load = load;
      if (mode === '성공') {
        assert.ok(result);
        const next = success(result);
        await f.call('cancel');
        assert.equal(await f.current(next.id), true);
      } else assert.ok(!result || 'code' in result);
      assert.equal(await f.current(first.id), mode !== '성공' && mode !== '전체 해제');
      if (ticket) await assert.rejects(f.call('commitWrite', ticket));
      if (mode === '전체 해제') failure(await f.connect(retry(a, first.handle)), 'CREDENTIAL_NOT_FOUND');
      await f.call('disconnect');
    }
  });
}

for (const action of ['cancel', 'forgetTemporary']) {
  test('임시 로그인 최초 인증의 늦은 성공을 폐기한다 · ' + action, async t => {
    const f = setup(t);
    const id = source();
    const save = t.mock.method(TemporaryCredentials.prototype, 'save');
    let entered!: () => void, finish!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const wait = new Promise<void>(resolve => { finish = resolve; });
    f.hooks.load = async () => {
      entered();
      await wait;
      return [];
    };
    const pending = f.connect(login(id)).catch(() => undefined);
    await Promise.race([started, pending.then(() => assert.fail('최초 인증 진입 실패'))]);
    await f.call(action, action === 'cancel' ? {} : id);
    finish();
    const stale = await pending;
    assert.ok(!stale || 'code' in stale);
    assert.equal(save.mock.callCount(), 0);
    assert.equal(f.loads(), 1);
  });
}

test('임시 로그인보다 늦게 끝난 이전 후보는 새 연결을 덮어쓰지 않는다', async t => {
  const f = setup(t);
  const a = login(source()), b = login(source(a.temporary.documentId)), c = login(source(a.temporary.documentId));
  const first = success(await f.connect(a));
  const load = f.hooks.load;
  let entered!: () => void, finish!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const wait = new Promise<void>(resolve => { finish = resolve; });
  f.hooks.load = async (...args) => {
    entered();
    await wait;
    return load(...args);
  };
  const pending = f.connect(b).catch(() => undefined);
  await Promise.race([started, pending.then(() => assert.fail('후보 진입 실패'))]);
  f.hooks.load = load;
  const last = success(await f.connect(c));
  finish();
  const stale = await pending;
  assert.ok(!stale || 'code' in stale);
  assert.equal(await f.current(first.id), false);
  assert.equal(await f.current(last.id), true);
  assert.equal(f.loads(), 3);
});

test('임시 로그인 인증 거절·삭제·해제·워커 종료 뒤 재사용을 차단한다', async t => {
  const f = setup(t);
  const load = f.hooks.load;
  for (const mode of ['인증 거절', '삭제', '해제', '종료']) {
    const id = source(), a = login(id);
    const first = success(await f.connect(a));
    const input = retry(a, first.handle);
    if (mode === '인증 거절') {
      await f.connect(login(source(id.documentId)));
      f.hooks.load = async () => { throw new ConnectionJobError('AUTH_DENIED'); };
      failure(await f.connect(input), 'AUTH_DENIED');
      f.hooks.load = load;
    } else if (mode === '삭제') assert.equal(await f.call('forgetTemporary', id), null);
    else if (mode === '해제') await f.call('disconnect');
    else f.restart();
    assert.equal(await f.current(first.id), false);
    const before = f.loads();
    failure(await f.connect(input), 'CREDENTIAL_NOT_FOUND');
    assert.equal(f.loads(), before);
  }
});

test('임시 로그인 비활성 30분 경계와 활성 대상 보존', async t => {
  const f = setup(t);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const a = login(source()), b = login(source(a.temporary.documentId));
  const first = success(await f.connect(a));
  const second = success(await f.connect(b));
  now += 30 * 60_000 - 1;
  const back = success(await f.connect(retry(a, first.handle)));
  now += 29 * 60_000;
  await f.prepare(back.id);
  now += 60_000;
  failure(await f.connect(retry(b, second.handle)), 'CREDENTIAL_NOT_FOUND');
  assert.equal(await f.current(back.id), true);
  assert.equal(f.loads(), 3);
});

for (const limit of [8, 64]) {
  test('임시 로그인 한도에서 모두 활성이면 기존 인증을 보존한다 · ' + limit, () => {
    // 한 패널에 동시 활성 세션을 만들지 않고 보관소 자체의 한도 처리를 검증한다.
    const vault = new TemporaryCredentials();
    const entries = new Map<string, string>();
    try {
      for (let i = 0; i <= limit; i++) {
        const panel = limit === 8 ? 'main' : String(i);
        const input = login(source());
        const key = sourceKey(panel, input.temporary);
        const save = () => vault.save(panel, key, input.temporary, input.remote, input.readOnly);
        if (i === limit) assert.throws(save, { code: 'CREDENTIAL_STORAGE' });
        else {
          save();
          entries.set(key, input.remote.password);
        }
      }
      for (const [key, password] of entries) assert.ok(vault.active(key) === password);
    } finally { vault.clear(); }
  });
}

for (const panels of [1, 9]) {
  test('임시 로그인 오래된 비활성 항목부터 폐기 · ' + (panels === 1 ? '패널' : '프로세스'), async t => {
    const f = setup(t);
    let now = Date.now();
    t.mock.method(Date, 'now', () => now);
    const documentId = randomUUID();
    const inputs: ReturnType<typeof retry>[] = [];
    const active = new Map<string, { id: string; index: number }>();
    for (let i = 0; i < (panels === 1 ? 9 : 65); i++) {
      now++;
      const a = login(source(documentId));
      const panel = String(Math.floor(i / 8) % panels);
      const entry = success(await f.connect(a, panel));
      active.set(panel, { id: entry.id, index: i });
      inputs.push(retry(a, entry.handle));
    }
    for (const [panel, entry] of active) assert.equal(await f.current(entry.id, panel), true);
    failure(await f.connect(inputs[0], '0'), 'CREDENTIAL_NOT_FOUND');
    success(await f.connect(inputs[1], '0'));
    for (const [panel, entry] of active) {
      if (panel === '0') continue;
      assert.equal(await f.current(entry.id, panel), true);
      success(await f.connect(inputs[entry.index], panel));
    }
  });
}

type Persistence = { ok: true; credentialRef: string } | { ok: false; code: string };
type Fixture = ReturnType<typeof setup>;

function deletion(input: Login, credentialRef: string) {
  const ref = { sourceId: input.temporary.sourceId, credentialRef };
  const hash = (text: string) => createHash('sha256').update(text).digest('hex');
  return { ...ref, binding: hash(credentialBindingText(ref, input.remote, input.readOnly, hash(input.remote.ca))) };
}

async function unused(f: Fixture, input: Login) {
  const result = await f.call('saveCredential', {
    sourceId: input.temporary.sourceId, remote: input.remote, readOnly: input.readOnly,
  }) as Persistence;
  assert.ok(result.ok);
  f.hooks.expectedWrites++;
  return deletion(input, result.credentialRef);
}

const removeUnused = (f: Fixture, input: ReturnType<typeof deletion>) =>
  f.call('removeUnusedCredential', input, 'other') as Promise<{ ok: true } | ConnectionFailure>;

test('미사용 참조 정리는 유효·잘못된·없는 참조 모두 조회와 삭제 없이 보류한다', async t => {
  const f = setup(t), a = login(source());
  const ref = await unused(f, a);
  const reads = t.mock.method(f.store, 'get');
  const deletes = t.mock.method(f.store, 'delete');
  for (const input of [ref, { ...ref, sourceId: randomUUID() },
    deletion({ ...a, readOnly: !a.readOnly }, ref.credentialRef), deletion(a, randomUUID())]) {
    assert.deepEqual(await removeUnused(f, input), { ok: false, code: 'CREDENTIAL_STORAGE' });
  }
  assert.equal(reads.mock.callCount(), 0);
  assert.equal(deletes.mock.callCount(), 0);
  assert.equal(f.savedCount(), 1);
});

test('미사용 참조 삭제는 다른 패널의 연결 후보와 활성 및 신규 발급 참조를 보호한다', async t => {
  const f = setup(t), a = login(source());
  const ref = await unused(f, a);
  const load = f.hooks.load;
  f.hooks.load = async (...args) => {
    failure(await removeUnused(f, ref) as ConnectionFailure, 'CREDENTIAL_STORAGE');
    return load(...args);
  };
  const connected = await f.connect(stored(a, ref.credentialRef));
  assert.ok('id' in connected);
  failure(await removeUnused(f, ref) as ConnectionFailure, 'CREDENTIAL_STORAGE');
  assert.ok(await f.current(connected.id));
  f.hooks.load = load;
  const b = login(source());
  const input = await candidate(f, b);
  const saved = await persist(f, input);
  assert.ok(saved.ok);
  f.hooks.expectedWrites++;
  failure(await removeUnused(f, deletion(b, saved.credentialRef)) as ConnectionFailure, 'CREDENTIAL_STORAGE');
  assert.equal(f.savedCount(), 2);
});

test('미사용 참조 정리 중복 요청은 모두 보류하고 기존 참조 연결을 유지한다', async t => {
  const f = setup(t), a = login(source());
  const ref = await unused(f, a);
  for (const result of await Promise.all([removeUnused(f, ref), removeUnused(f, ref)])) {
    assert.deepEqual(result, { ok: false, code: 'CREDENTIAL_STORAGE' });
  }
  assert.equal(f.savedCount(), 1);
  const info = await f.connect(stored(a, ref.credentialRef));
  assert.ok('id' in info && await f.current(info.id));
});

for (const action of ['cancel', 'disconnect']) {
  for (const operation of ['connect', 'testConnection']) {
    test('미사용 삭제 지연 보호 · ' + operation + ' · ' + action, async t => {
      const f = setup(t), a = login(source());
      const ref = await unused(f, a);
      let entered!: () => void, finish!: () => void;
      const started = new Promise<void>(resolve => { entered = resolve; });
      const wait = new Promise<void>(resolve => { finish = resolve; });
      f.hooks.load = async () => { entered(); await wait; return []; };
      f.hooks.databases = async () => { entered(); await wait; return { ok: true, databases: [] }; };
      const pending = f.call(operation, stored(a, ref.credentialRef)).catch(() => undefined);
      await Promise.race([started, pending.then(() => assert.fail('모의 작업 진입 실패'))]);
      try {
        await f.call(action);
        failure(await removeUnused(f, ref) as ConnectionFailure, 'CREDENTIAL_STORAGE');
        assert.equal(f.savedCount(), 1);
      } finally { finish(); }
      await pending;
      assert.deepEqual(await removeUnused(f, ref), { ok: false, code: 'CREDENTIAL_STORAGE' });
      assert.equal(f.savedCount(), 1);
    });
  }
}

async function candidate(f: Fixture, input: Login, panel = 'main') {
  const { id, handle } = success(await f.connect(input, panel));
  const { documentId, sourceId, generation } = input.temporary;
  return { connectionId: id, handle, documentId, sourceId, generation };
}

async function persist(f: Fixture, request: Awaited<ReturnType<typeof candidate>>, panel = 'main') {
  const result = await f.call('persistCredential', request, panel) as Persistence;
  // 오류 원문·핸들·암호가 응답이나 실패 출력으로 흘러가지 않도록 형식만 확인한다.
  assert.ok(result && typeof result.ok === 'boolean' && Object.keys(result).length === 2);
  if (result.ok) assert.ok(uuid.test(result.credentialRef) && result.credentialRef !== request.handle);
  else assert.ok(['CREDENTIAL_INVALID', 'CREDENTIAL_NOT_FOUND', 'CREDENTIAL_STORAGE'].includes(result.code));
  return result;
}

function stored(input: Login, credentialRef: string) {
  const { sourceId, documentId } = input.temporary;
  return { sourceId, source: { sourceId, documentId }, credentialRef, path: '',
    readOnly: input.readOnly, remote: { ...input.remote, password: '' } };
}

test('연결 암호 저장은 최초 직접 입력만 한 번 허용하고 저장 직후 활성 연결을 유지한다', async t => {
  const f = setup(t);
  const a = login(source());
  const input = await candidate(f, a);
  assert.equal(f.savedCount(), 0);
  const result = await persist(f, input);
  assert.ok(result.ok);
  f.hooks.expectedWrites = 1;
  assert.equal(await f.current(input.connectionId), true);
  failure(await persist(f, input) as ConnectionFailure, 'CREDENTIAL_INVALID');
  assert.equal(f.savedCount(), 1);
  f.restart();
  const ref = stored(a, result.credentialRef);
  ref.source.documentId = randomUUID();
  const load = f.hooks.load;
  f.hooks.load = async (...args) => {
    assert.ok(args[1]?.password === a.remote.password);
    return load(...args);
  };
  const reopened = await f.connect(ref);
  assert.ok('id' in reopened && !reopened.temporaryHandle);
  assert.ok(!(await persist(f, { ...input, connectionId: reopened.id, documentId: ref.source.documentId })).ok);
  assert.equal(f.loads(), 2);
});

test('연결 암호 저장은 타 패널과 잘못된 연결·문서·소스·세대·핸들을 거부한다', async t => {
  const f = setup(t);
  const a = login(source());
  for (const key of ['connectionId', 'documentId', 'sourceId', 'generation', 'handle', 'panel']) {
    const input = await candidate(f, a);
    const bad = key === 'panel' ? input : { ...input, [key]: key === 'generation' ? 2 : randomUUID() };
    const denied = await persist(f, bad, key === 'panel' ? 'other' : 'main');
    assert.ok(!denied.ok && denied.code === (key === 'panel' ? 'CREDENTIAL_NOT_FOUND' : 'CREDENTIAL_INVALID'));
    assert.equal(await f.current(input.connectionId), true);
  }
  const stale = await candidate(f, a);
  const next = await candidate(f, login(source(a.temporary.documentId)));
  const denied = await persist(f, stale);
  assert.ok(!denied.ok && denied.code === 'CREDENTIAL_INVALID');
  assert.equal(await f.current(next.connectionId), true);
  assert.equal(f.savedCount(), 0);
});

test('연결 암호 저장은 한시 핸들 재인증 후 새 핸들로도 허용하지 않는다', async t => {
  const f = setup(t);
  const a = login(source());
  const first = await candidate(f, a);
  await candidate(f, login(source(a.temporary.documentId)));
  const back = success(await f.connect(retry(a, first.handle)));
  assert.ok(!(await persist(f, { ...first, connectionId: back.id, handle: back.handle })).ok);
  assert.equal(await f.current(back.id), true);
  assert.equal(f.savedCount(), 0);
});

test('연결 암호 저장 후 참조는 같은 계정·권한·TLS·CA에만 사용한다', async t => {
  const f = setup(t);
  const a = login(source());
  const result = await persist(f, await candidate(f, a));
  assert.ok(result.ok);
  f.hooks.expectedWrites = 1;
  const ref = stored(a, result.credentialRef);
  for (const patch of [{ user: randomUUID() }, { database: randomUUID() }, { tls: false },
    { verifyCertificate: false }, { ca: randomUUID() }]) {
    failure(await f.connect({ ...ref, remote: { ...ref.remote, ...patch } }), 'CREDENTIAL_INVALID');
  }
  failure(await f.connect({ ...ref, readOnly: !ref.readOnly }), 'CREDENTIAL_INVALID');
  const other = source(ref.source.documentId);
  failure(await f.connect({ ...ref, source: other, sourceId: other.sourceId }), 'CREDENTIAL_INVALID');
  assert.equal(f.loads(), 1);
  assert.ok('id' in await f.connect(ref));
});

test('연결 암호 저장 장애 시 신규 참조만 정리하고 기존 참조와 활성 연결을 유지한다', async t => {
  const f = setup(t);
  const a = login(source());
  const previous = await persist(f, await candidate(f, a));
  assert.ok(previous.ok);
  const next = { ...a, remote: { ...a.remote, password: randomUUID() } };
  const input = await candidate(f, next);
  f.hooks.afterSet = async () => { throw Error(next.remote.password); };
  const result = await persist(f, input);
  assert.ok(!result.ok && result.code === 'CREDENTIAL_STORAGE');
  f.hooks.expectedWrites = 3;
  assert.equal(f.savedCount(), 1);
  assert.equal(await f.current(input.connectionId), true);
  assert.ok('id' in await f.connect(stored(a, previous.credentialRef)));
});

test('연결 암호 저장 만료와 취소 및 전환 후 늦게 완료된 신규 저장을 구분한다', async t => {
  const f = setup(t);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const a = login(source());
  const expired = await candidate(f, a);
  now += 30 * 60_000;
  const missing = await persist(f, expired);
  assert.ok(!missing.ok && missing.code === 'CREDENTIAL_NOT_FOUND');
  const old = await persist(f, await candidate(f, a));
  assert.ok(old.ok);
  f.hooks.expectedWrites = 1;
  for (const action of ['cancel', 'switch']) {
    const request = await candidate(f, a);
    let active = request.connectionId;
    f.hooks.afterSet = async () => {
      if (action === 'cancel') await f.call('cancel');
      else active = (await candidate(f, login(source(a.temporary.documentId)))).connectionId;
    };
    const result = await persist(f, request);
    assert.ok(!result.ok && result.code === 'CREDENTIAL_INVALID');
    f.hooks.expectedWrites += 2;
    assert.equal(f.savedCount(), 1);
    assert.equal(await f.current(active), true);
    assert.ok('id' in await f.connect(stored(a, old.credentialRef)));
  }
});

test('연결 암호 저장 지연 중 같은 요청은 중복 저장하지 않고 다른 소스와 분리한다', async t => {
  const f = setup(t);
  const a = login(source()), b = login(source(a.temporary.documentId));
  const first = await candidate(f, a);
  const peer = await candidate(f, a, 'peer');
  const second = await candidate(f, b, 'other');
  let entered!: () => void, finish!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const wait = new Promise<void>(resolve => { finish = resolve; });
  f.hooks.afterSet = async () => { f.hooks.afterSet = async () => {}; entered(); await wait; };
  const pending = persist(f, first);
  await Promise.race([started, pending.then(() => assert.fail('저장 진입 실패'))]);
  const denied = await persist(f, peer, 'peer');
  assert.ok(!denied.ok && denied.code === 'CREDENTIAL_INVALID');
  const ref = { sourceId: first.sourceId, credentialRef: randomUUID() };
  for (const [name, payload] of [
    ['removeCredential', ref], ['discardTemporaryHandle', { ...peer, ...ref }],
    ['saveCredential', { sourceId: first.sourceId, remote: a.remote, readOnly: a.readOnly }],
  ] as const) {
    failure(await f.call(name, payload, 'peer') as ConnectionFailure, 'CREDENTIAL_INVALID');
  }
  const two = await persist(f, second, 'other');
  finish();
  const one = await pending;
  assert.ok(one.ok && two.ok && one.credentialRef !== two.credentialRef);
  f.hooks.expectedWrites = 2;
  assert.equal(f.savedCount(), 2);
  assert.equal(await f.current(first.connectionId), true);
  assert.equal(await f.current(second.connectionId, 'other'), true);
  failure(await f.connect(stored(a, two.credentialRef)), 'CREDENTIAL_INVALID');
  failure(await f.connect(stored(b, one.credentialRef), 'other'), 'CREDENTIAL_INVALID');
});

for (const method of ['saveCredential', 'persistCredential']) {
  test('연결 암호 저장 프로필 반영 후 재조회만 실패하면 구·신 참조를 모두 보존한다 · ' + method, async t => {
    const f = setup(t);
    const id = source(), a = login(id);
    const next = { ...a, remote: { ...a.remote, password: randomUUID() } };
    const save = async (input: Login) => await f.call('saveCredential', {
      sourceId: id.sourceId, remote: input.remote, readOnly: input.readOnly,
    }) as Persistence;
    const old = await save(a);
    assert.ok(old.ok);
    const discard = t.mock.method(TemporaryCredentials.prototype, 'discardHandle');
    const result = method === 'saveCredential' ? await save(next) : await persist(f, await candidate(f, next));
    assert.ok(result.ok && result.credentialRef !== old.credentialRef);
    f.hooks.expectedWrites = 2;
    // 패널의 프로필 기록과 판독 장애만 모의한다. 반영 여부가 불명확하면 정리 요청을 보내지 않는다.
    const profiles = new Map([[id.sourceId, old.credentialRef]]);
    const read = async () => profiles.get(id.sourceId);
    profiles.set(id.sourceId, result.credentialRef);
    const failedRead = async () => { await read(); throw Error(); };
    await assert.rejects(failedRead());
    assert.equal(discard.mock.callCount(), 0);
    assert.equal(f.savedCount(), 2);
    f.restart();
    const actual = await read();
    assert.ok(actual === result.credentialRef);
    const load = f.hooks.load;
    const documentId = randomUUID();
    for (const [input, ref] of [[next, actual], [a, old.credentialRef]] as const) {
      const auth = stored(input, ref);
      auth.source.documentId = documentId;
      const before = f.loads();
      failure(await f.connect({ ...auth, remote: { ...auth.remote, host: 'other.invalid' } }), 'CREDENTIAL_INVALID');
      assert.equal(f.loads(), before);
      f.hooks.load = async (...args) => {
        assert.ok(args[1]?.password === input.remote.password);
        return load(...args);
      };
      assert.ok('id' in await f.connect(auth));
    }
  });
}

test('연결 암호 저장 후 핸들만 폐기하고 다른 소스와 활성 세션을 보존한다', async t => {
  const f = setup(t);
  const a = login(source()), b = login(source(a.temporary.documentId));
  const previous = await candidate(f, b);
  const input = await candidate(f, a);
  const saved = await persist(f, input);
  assert.ok(saved.ok);
  f.hooks.expectedWrites = 1;
  const discard = { ...input, credentialRef: saved.credentialRef };
  const wrong = await f.call('discardTemporaryHandle', { ...discard, generation: 2 }) as { code: string };
  assert.equal(wrong.code, 'CREDENTIAL_INVALID');
  assert.equal(await f.current(input.connectionId), true);
  const inactive = t.mock.method(TemporaryCredentials.prototype, 'inactive');
  const done = await f.call('discardTemporaryHandle', discard) as { ok: boolean };
  assert.ok(done.ok && Object.keys(done).length === 1);
  assert.equal(await f.current(input.connectionId), true);
  const repeated = await f.call('discardTemporaryHandle', discard) as { code: string };
  assert.equal(repeated.code, 'CREDENTIAL_NOT_FOUND');
  success(await f.connect(retry(b, previous.handle)));
  const vault = inactive.mock.calls[0]?.this as TemporaryCredentials;
  assert.ok(vault && !vault['entries'].has(sourceKey('main', a.temporary)));
  failure(await f.connect(retry(a, input.handle)), 'CREDENTIAL_NOT_FOUND');
  assert.ok('id' in await f.connect(stored(a, saved.credentialRef)));
});

test('연결 암호 저장 후 핸들 정리 실패에도 활성 연결과 저장 참조가 유효하다', async t => {
  const f = setup(t);
  const a = login(source());
  const input = await candidate(f, a);
  const saved = await persist(f, input);
  assert.ok(saved.ok);
  f.hooks.expectedWrites = 1;
  t.mock.method(TemporaryCredentials.prototype, 'discardHandle', () => { throw Error(a.remote.password); });
  const reply = await f.call('discardTemporaryHandle', { ...input, credentialRef: saved.credentialRef }) as { ok: boolean; code: string };
  assert.ok(!reply.ok && reply.code === 'CREDENTIAL_STORAGE' && Object.keys(reply).length === 2);
  assert.equal(await f.current(input.connectionId), true);
  assert.equal(f.savedCount(), 1);
  f.restart();
  assert.ok('id' in await f.connect(stored(a, saved.credentialRef)));
});

test('저장 참조는 빈 입력 재연결·연결 테스트·인증 실패·취소 후에도 바뀌지 않는다', async t => {
  const f = setup(t);
  const id = source(), original = login(id);
  const { remote, readOnly } = original;
  const saved = await f.call('saveCredential', { sourceId: id.sourceId, remote, readOnly }) as { ok: boolean; credentialRef: string };
  assert.ok(saved.ok && uuid.test(saved.credentialRef));
  f.hooks.expectedWrites = 1;
  const ref = { path: '', source: id, sourceId: id.sourceId, credentialRef: saved.credentialRef,
    readOnly, remote: { ...remote, password: '' } };
  const candidate = { ...original, remote: { ...remote, password: randomUUID() } };
  const initial = await f.connect(ref);
  assert.ok('id' in initial && !initial.temporaryHandle);
  const probe = await f.call('testConnection', { path: '', remote: candidate.remote, readOnly }) as { ok: boolean };
  assert.ok(probe.ok && !JSON.stringify(probe).includes(candidate.remote.password));
  assert.equal(await f.current(initial.id), true);
  const load = f.hooks.load;
  f.hooks.load = async () => { throw new ConnectionJobError('AUTH_DENIED'); };
  failure(await f.connect(candidate), 'AUTH_DENIED');
  f.hooks.load = async () => {
    await f.call('cancel');
    return [];
  };
  await assert.rejects(f.connect(candidate), /취소/);
  f.restart();
  // 같은 설정의 새 문서에서 기존 참조가 최초 암호로 연결되는지 확인한다.
  f.hooks.load = async (...args) => {
    assert.ok(args[1]?.password === remote.password);
    return load(...args);
  };
  const reopened = await f.connect({ ...ref, source: { ...id, documentId: randomUUID() } });
  assert.ok('id' in reopened && !reopened.temporaryHandle);
  assert.equal(f.loads(), 4);
});

test('임시 로그인과 저장 참조·SQLite·테스트를 분리하고 소스 제거 후 저장 참조를 유지한다', async t => {
  const f = setup(t);
  const id = source(), a = login(id);
  const { remote, readOnly } = a;
  const saved = await f.call('saveCredential', { sourceId: id.sourceId, remote, readOnly }) as { ok: boolean; credentialRef: string };
  assert.ok(saved.ok);
  f.hooks.expectedWrites = 1;
  const ref = { source: id, sourceId: id.sourceId, credentialRef: saved.credentialRef, path: '', readOnly, remote: { ...remote, password: '' } };
  failure(await f.connect({ ...ref, source: source(id.documentId) }), 'CREDENTIAL_INVALID');
  const other = source(id.documentId);
  for (const input of [ref, { path: '', source: other }]) {
    const info = await f.connect(input);
    assert.ok('id' in info && !info.temporaryHandle);
    assert.equal(await f.current(info.id), true);
    const candidate = login(source(id.documentId), true);
    candidate.remote.tls = false;
    const load = f.hooks.load;
    f.hooks.load = async () => { throw new ConnectionJobError('NETWORK'); };
    failure(await f.connect(candidate), 'NETWORK');
    f.hooks.load = load;
    assert.equal(await f.current(info.id), true);
    await f.call('forgetTemporary', input.source);
    assert.equal(await f.current(info.id), false);
  }
  const again = await f.connect(ref);
  assert.ok('id' in again && !again.temporaryHandle);
  failure(await f.call('testConnection', a) as Reply, 'CREDENTIAL_INVALID');
  assert.equal(await f.current(again.id), true);
});
