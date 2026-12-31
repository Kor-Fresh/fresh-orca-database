import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { OrcaWorkerApi, PanelRequestContext } from 'orca/worker';
import type { RemoteConnection, Table } from '../src/protocol.ts';
import { ConnectionJobError, DatabaseService } from '../src/utils/database.ts';
import { isDeepStrictEqual } from 'node:util';
import activate, { deactivate } from '../src/worker.ts';

const remote: RemoteConnection = { engine: 'postgres', host: 'mock.invalid', port: 5432, database: 'fixture', user: 'fixture', password: 'synthetic', tls: true, ca: 'mock-ca' };

// 취소 후에도 응답할 수 있는 모의 작업으로 완료 순서를 직접 제어한다.
class MockService extends DatabaseService {
  listDenied = false;
  jobs: { signal: AbortSignal; resolve: (tables: Table[]) => void; reject: (error: Error) => void }[] = [];
  protected override loadTables(path: string, config: RemoteConnection | undefined, signal: AbortSignal) {
    assert.equal(path, '');
    assert.ok(isDeepStrictEqual(config, { ...remote, verifyCertificate: true }));
    return new Promise<Table[]>((resolve, reject) => this.jobs.push({ signal, resolve, reject }));
  }
  protected override async loadDatabases(config: RemoteConnection, signal: AbortSignal) {
    await this.loadTables('', config, signal);
    if (this.listDenied) return { ok: true as const, databases: [], databaseListUnavailable: true };
    return { ok: true as const, databases: ['fixture'] };
  }
}

test('패널 연결 테스트는 메모리 연결 결과에서 성공 여부만 반환한다', async () => {
  const handlers = new Map<string, (input: unknown, context: PanelRequestContext) => unknown>();
  activate({ panels: { handle: handlers.set.bind(handlers) } } as unknown as OrcaWorkerApi);
  try {
    const context: PanelRequestContext = { panel: { id: 'p', surface: 'panel', contributionId: 'database' }, signal: new AbortController().signal };
    const probe = handlers.get('database.testConnection')!;
    assert.deepEqual(await probe({ path: '' }, context), { ok: true });
    await assert.rejects(async () => probe({ path: '', remote: { ...remote, port: 0 } }, context), /^Error: 연결 테스트에 실패했습니다\.$/);
  } finally { deactivate(); }
});

test('연결 테스트는 세션을 보존하고 패널 취소 시에만 기존 승인을 폐기한다', async () => {
  const db = new MockService();
  const first = db.connect('p', '', undefined, remote, false);
  db.jobs[0].resolve([]);
  const info = await first;
  const session = db['sessions'].get('p')!;
  for (const outcome of ['success', 'denied', 'failure', 'cancel', 'abort']) {
    const ticket = db.prepareWrite('p', info.id, 'DELETE FROM fixture');
    const before = structuredClone(session);
    db.listDenied = outcome === 'denied';
    const controller = new AbortController();
    const probe = db.testConnection('p', '', controller.signal, remote, true);
    const job = db.jobs.at(-1)!;
    if (outcome === 'cancel') db.cancel('p');
    if (outcome === 'abort') controller.abort();
    if (outcome === 'failure') job.reject(new ConnectionJobError('AUTH_DENIED'));
    else job.resolve([]);
    if (outcome === 'success') assert.deepEqual(await probe, { ok: true, databases: ['fixture'] });
    else if (outcome === 'denied') assert.ok(isDeepStrictEqual(await probe, { ok: true, databases: [], databaseListUnavailable: true }));
    else if (outcome === 'failure') {
      const error = await probe.catch(error => error);
      assert.ok(error instanceof ConnectionJobError && error.code === 'AUTH_DENIED' && error.message === '연결 테스트에 실패했습니다.');
    } else await assert.rejects(probe, /취소/);
    if (outcome === 'cancel') before.ticket = undefined;
    assert.ok(isDeepStrictEqual(db['sessions'].get('p'), before));
    assert.ok(session.ticket === (outcome === 'cancel' ? undefined : ticket));
  }
});

test('TLS 또는 인증서 검증 설정을 바꾼 연결이 실패하면 기존 세션과 승인을 폐기한다', async () => {
  class Service extends DatabaseService {
    protected override async loadTables(_path: string, config: RemoteConnection | undefined): Promise<Table[]> {
      if (!config?.tls || !config.verifyCertificate) throw new ConnectionJobError('DB_PERMISSION');
      return [];
    }
  }
  const db = new Service();
  const config = { ...remote, engine: 'mariadb', port: 3306 };
  for (const patch of [{ tls: false }, { verifyCertificate: false }]) {
    const info = await db.connect('p', '', undefined, config, false);
    const ticket = db.prepareWrite('p', info.id, 'DELETE FROM fixture');
    const failure = await db.connect('p', '', undefined, { ...config, ...patch }, false).catch(error => error);
    assert.ok(failure instanceof ConnectionJobError && failure.code === 'DB_PERMISSION');
    assert.equal(db['sessions'].size, 0);
    await assert.rejects(db.commitWrite('p', ticket.token, AbortSignal.abort()), /유효하지/);
  }
  db.dispose();
});

test('중첩 연결은 최신 세션과 승인을 유지하고 다른 패널과 독립적이다', async () => {
  const db = new MockService();
  const old = db.connect('p', '', undefined, remote);
  const other = db.connect('q', '', undefined, remote);
  await assert.rejects(db.testConnection('p', '', undefined, remote), /실패/);
  assert.equal(db.jobs[0].signal.aborted, false);
  const latest = db.connect('p', '', undefined, remote, false);
  assert.equal(db.jobs[0].signal.aborted, true);
  db.jobs[2].resolve([]);
  const info = await latest;
  const ticket = db.prepareWrite('p', info.id, 'DELETE FROM fixture');
  db.jobs[0].resolve([]);
  await assert.rejects(old, /취소/);
  assert.equal(db['sessions'].get('p')?.ticket, ticket);
  assert.equal(db.jobs[1].signal.aborted, false);
  db.jobs[1].resolve([]);
  assert.equal((await other).id, db['sessions'].get('q')?.info.id);
});

test('최신 연결 실패·입력 거부·해제 후 이전 응답으로 세션을 복구하지 않는다', async () => {
  for (const outcome of ['failure', 'invalid', 'disconnect']) {
    const db = new MockService();
    const old = db.connect('p', '', undefined, remote);
    if (outcome === 'disconnect') db.disconnect('p');
    else if (outcome === 'invalid') await assert.rejects(db.connect('p', '', undefined, { ...remote, port: -1 }), /포트/);
    else {
      const latest = db.connect('p', '', undefined, remote);
      db.jobs[1].reject(Object.assign(Error('synthetic-marker'), { code: 'AUTH_DENIED' }));
      const error = await latest.catch(error => error);
      assert.ok(error instanceof ConnectionJobError && error.code === 'UNKNOWN' && error.message === '원격 DB 연결에 실패했습니다.');
    }
    db.jobs[0].resolve([]);
    await assert.rejects(old, /취소/);
    assert.equal(db['sessions'].size, 0);
  }
});

test('실제 연결은 검증 전 승인을 폐기하며 이전 요청이 끝나도 전환 중 재승인과 실행을 막는다', async () => {
  const db = new MockService();
  const first = db.connect('p', '', undefined, remote, false);
  db.jobs[0].resolve([]);
  const { id } = await first;
  const prepare = () => db.prepareWrite('p', id, 'DELETE FROM fixture');
  const invalid = prepare();
  await assert.rejects(db.connect('p', '', undefined, { ...remote, tls: null }, false), /TLS/);
  await assert.rejects(db.commitWrite('p', invalid.token, AbortSignal.abort()), /유효하지/);
  const ticket = prepare();
  const old = db.connect('p', '', undefined, remote, false);
  const latest = db.connect('p', '', undefined, remote, false);
  db.jobs[1].resolve([]);
  await assert.rejects(old, /취소/);
  assert.throws(prepare, /진행|실행 중/);
  await assert.rejects(db.query('p', id, 'SELECT 1', AbortSignal.abort()), /실행 중/);
  await assert.rejects(db.commitWrite('p', ticket.token, AbortSignal.abort()), /유효하지/);
  db.jobs[2].reject(Error('실패'));
  await assert.rejects(latest, /실패/);
  await assert.rejects(db.commitWrite('p', ticket.token, AbortSignal.abort()), /유효하지/);
  const next = prepare();
  await assert.rejects(db.describe('p', id, 'unknown'), /객체/);
  assert.equal(db['sessions'].get('p')?.ticket, next);
  db.cancel('p');
  await assert.rejects(db.commitWrite('p', next.token, AbortSignal.abort()), /유효하지/);
  const previous = prepare();
  const changed = db.connect('p', '', undefined, remote, true);
  db.jobs.at(-1)!.reject(Error('실패'));
  await assert.rejects(changed, /실패/);
  assert.equal(db['sessions'].has('p'), false);
  assert.throws(prepare);
  await assert.rejects(db.commitWrite('p', previous.token, AbortSignal.abort()), /유효하지/);
});

test('테스트는 세션을 만들지 않으며 동시 패널 제한을 우회하지 않는다', async () => {
  const db = new MockService();
  const jobs = Array.from({ length: 16 }, (_, index) => db.testConnection(String(index), '', undefined, remote));
  await assert.rejects(db.testConnection('extra', '', undefined, remote), /실패/);
  await assert.rejects(db.connect('extra', '', undefined, remote), /16개/);
  for (const job of db.jobs) job.resolve([]);
  await Promise.all(jobs);
  assert.equal(db['sessions'].size, 0);
});
