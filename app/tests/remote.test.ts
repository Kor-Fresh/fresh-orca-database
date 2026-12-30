import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import childProcess, { type SpawnOptions } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { remoteJob } from '../src/utils/remote-job.ts';
import { remoteConfig, remoteLabel } from '../src/utils/remote-config.ts';
import { executeJob, DatabaseService, restoreMysqlTables } from '../src/utils/database.ts';
import type { RemoteConnection, QueryResult, Table } from '../src/protocol.ts';

const remote: RemoteConnection = { engine: 'postgres', host: 'db.example.test', port: 5432, database: 'fixture', user: 'tester', password: 'test-secret-not-real', tls: true };

test('Windows Orca AOT 호스트만 같은 설치의 Electron Node 모드로 자식 작업을 실행한다', {
  skip: process.platform !== 'win32',
}, async () => {
  const original = process.execPath;
  const spawn = childProcess.spawn;
  const root = 'C:/Orca Fixture';
  const suffix = 'resources/runtime/bun-aot/orca-runtime.exe';
  const electron = 'C:\\Orca Fixture\\Orca.exe';
  const intercepted = Error('실행기 선택 확인');
  const password = randomUUID();
  let selected = '';
  let nodeMode = false;
  try {
    // 실제 프로세스를 시작하지 않고 실행 파일과 필수 옵션만 확인한다.
    childProcess.spawn = (file: string, args?: readonly string[] | SpawnOptions, options?: SpawnOptions) => {
      selected = file;
      nodeMode = options?.env?.ELECTRON_RUN_AS_NODE === '1' && options.windowsHide === true &&
        options.shell === false && Array.isArray(args) && args.includes('-e') &&
        !file.includes(password) && !args.some(arg => arg.includes(password));
      throw intercepted;
    };
    syncBuiltinESMExports();
    for (const [host, expected] of [
      [root + '/' + suffix, electron],
      [(root + '/' + suffix.toUpperCase()).replaceAll('/', '\\'), electron],
      [root + '/node.exe'], [root + '/orca-runtime.exe'], [root + '/other-' + suffix],
      [root + '/' + suffix + '.bak'], ['./' + suffix],
    ]) {
      process.execPath = host;
      const result = await executeJob({ path: '', action: 'databases', remote: { ...remote, engine: 'mariadb', host: '127.0.0.1', password }, sql: '', write: false }).catch(error => error);
      assert.ok(result === intercepted && nodeMode && selected === (expected ?? host));
    }
  } finally {
    process.execPath = original;
    childProcess.spawn = spawn;
    syncBuiltinESMExports();
  }
});

function postgresFixture(rows: unknown[][] = [[1, null]], catalog: Record<string, unknown>[] = []) {
  const calls: { text: string; values?: unknown[]; queryMode?: string; rowMode?: string }[] = [];
  let options: any;
  let closed = false;
  class Query extends EventEmitter {
    config: any;
    constructor(config: any) { super(); this.config = config; }
  }
  class Client extends EventEmitter {
    constructor(config: any) { super(); options = config; }
    async connect() {}
    async end() { closed = true; }
    query(query: any) {
      if (query instanceof Query) {
        calls.push(query.config);
        queueMicrotask(() => {
          const metadata = { fields: [{ name: 'value' }, { name: 'empty' }], command: 'SELECT', rowCount: rows.length };
          for (const row of rows) query.emit('row', row, metadata);
          query.emit('end', metadata);
        });
        return query;
      }
      calls.push(query); return Promise.resolve({ rows: catalog });
    }
  }
  return { load: () => ({ Client, Query }), calls, options: () => options, closed: () => closed };
}

function mysqlFixture(catalog: Record<string, unknown>[] | Error = [], connectionError: Error | null = null) {
  const calls: string[] = [];
  let options: any;
  let closed = false;
  class Connection extends EventEmitter {
    connect(callback: (error: Error | null) => void) { callback(connectionError); }
    destroy() { closed = true; }
    promise() { return { execute: async (sql: string) => {
      calls.push(sql);
      if (catalog instanceof Error) throw catalog;
      return [catalog];
    } }; }
    query(config: { sql: string; rowsAsArray: boolean }) {
      assert.equal(config.rowsAsArray, true); calls.push(config.sql);
      const query = new EventEmitter();
      queueMicrotask(() => {
        query.emit('fields', [{ name: 'same' }, { name: 'same' }], 0);
        query.emit('result', ['9223372036854775807', null], 0);
        query.emit('fields', [{ name: 'next' }], 1);
        query.emit('result', ['second'], 1);
        query.emit('result', { affectedRows: 2 }, 2);
        query.emit('end');
      });
      return query;
    }
  }
  return { load: () => ({ createConnection: (config: any) => { options = config; return new Connection(); } }), calls, options: () => options, closed: () => closed };
}

test('연결 입력은 엔진·포트·호스트·TLS를 검증하고 표시 정보에 비밀번호를 넣지 않음', () => {
  assert.ok(isDeepStrictEqual(remoteConfig(remote), { ...remote, verifyCertificate: true, ca: undefined }));
  for (const patch of [{ engine: 'oracle' }, { host: 'postgres://user:secret@host' }, { port: 0 }, { port: 1.5 }, { tls: 'false' }, { database: null }, { database: 'a'.repeat(129) }, { password: '\0' }]) assert.throws(() => remoteConfig({ ...remote, ...patch }));
  assert.equal(remoteConfig({ ...remote, password: '', tls: false }).tls, false);
  assert.equal(remoteLabel(remote).includes(remote.password), false);
});

test('신규 명시값과 구버전 TLS 설정을 구분하고 검증할 때만 CA를 적용한다', async () => {
  for (const engine of ['mariadb', 'mysql', 'postgres'] as const) {
    for (const options of [{ tls: true }, { tls: true, verifyCertificate: false },
      { tls: true, verifyCertificate: true }, { tls: false }]) {
      const config = remoteConfig({ ...remote, engine, ...options, ca: 'synthetic-ca' });
      const verify = options.verifyCertificate !== false;
      assert.equal(config.verifyCertificate, verify);
      assert.equal(config.tls, options.tls);
      assert.ok(config.ca === (options.tls && verify ? 'synthetic-ca' : undefined));
      const fixture = engine === 'postgres' ? postgresFixture() : mysqlFixture();
      await remoteJob({ remote: config, action: 'databases', sql: '', write: false }, fixture.load);
      const ssl = fixture.options().ssl;
      if (!options.tls) assert.ok(!ssl);
      else {
        assert.equal(ssl.rejectUnauthorized, verify);
        if (engine !== 'postgres') assert.equal(ssl.verifyIdentity, verify);
        assert.ok(ssl.ca === config.ca);
      }
    }
  }
  const fixture = mysqlFixture([], Object.assign(Error('synthetic-marker'), { code: 'HANDSHAKE_NO_SSL_SUPPORT' }));
  let attempts = 0;
  const config = remoteConfig({ ...remote, engine: 'mariadb', verifyCertificate: false });
  const failure = await remoteJob({ remote: config, action: 'databases', sql: '', write: false }, () => {
    attempts++;
    return fixture.load();
  }).catch(error => error);
  assert.ok(failure instanceof Error && 'code' in failure && failure.code === 'TLS');
  assert.equal(attempts, 1);
  assert.equal(fixture.options().ssl.rejectUnauthorized, false);
});

test('MySQL·MariaDB 서버 연결과 목록 조회에서 빈 결과·권한 거부·접속 실패를 구분한다', async () => {
  for (const engine of ['mysql', 'mariadb'] as const) {
    const config = remoteConfig({ ...remote, engine, port: 3306, database: '' });
    const job = { remote: config, action: 'databases' as const, sql: '', write: false };
    const schema = mysqlFixture();
    assert.deepEqual(await remoteJob({ ...job, action: 'schema' }, schema.load), []);
    assert.equal(schema.options().database, undefined);
    assert.equal(schema.calls.length, 0);
    assert.equal(schema.closed(), true);
    const empty = mysqlFixture();
    assert.deepEqual(await remoteJob(job, empty.load), { ok: true, databases: [] });
    assert.match(empty.calls[0], /information_schema\.SCHEMATA/i);
    assert.equal(empty.closed(), true);
    const listed = mysqlFixture([{ name: 'fixture' }]);
    assert.deepEqual(await remoteJob({ ...job, remote: { ...config, database: 'fixture' } }, listed.load), { ok: true, databases: ['fixture'] });
    assert.equal(listed.options().database, 'fixture');
    const denied = mysqlFixture(Error('access denied ' + remote.password));
    assert.deepEqual(await remoteJob(job, denied.load), { ok: true, databases: [], databaseListUnavailable: true });
    assert.equal(denied.closed(), true);
    const failed = mysqlFixture([], Error('authentication failed synthetic-marker'));
    const failure = await remoteJob(job, failed.load).catch(error => error);
    assert.ok(failure instanceof Error && 'code' in failure && failure.code === 'UNKNOWN' && failure.message === '원격 DB 연결에 실패했습니다.');
    assert.equal(failed.calls.length, 0);
    assert.equal(failed.closed(), true);
  }
});

test('MariaDB 자식은 테이블 800개를 중복 필드 없이 전송한다', async () => {
  const config = { ...remote, engine: 'mariadb' as const, port: 3306 };
  const rows = Array.from({ length: 800 }, (_, i) => ({
    schema: 'fixture', name: 'fixture_table_' + i, kind: 'table',
  }));
  const objects = await remoteJob({
    remote: config, action: 'schema', sql: '', write: false,
  }, mysqlFixture(rows).load);
  assert.ok(isDeepStrictEqual(objects, rows));
  assert.equal(Buffer.byteLength(JSON.stringify(objects)), 50291);
  const restored = restoreMysqlTables(JSON.parse(JSON.stringify(objects)));
  assert.equal(restored.length, rows.length);
  assert.equal(new Set(restored.map(object => object.key)).size, rows.length);
  for (const [i, row] of rows.entries()) {
    assert.ok(isDeepStrictEqual(restored[i], {
      ...row, key: 'table:7:fixture' + row.name, ddl: '',
      previewSql: 'SELECT * FROM `fixture`.`' + row.name + '` LIMIT 500;',
    }));
  }
  assert.equal(Buffer.byteLength(JSON.stringify(restored.slice(0, 500))), 91171);
  assert.equal(Buffer.byteLength(JSON.stringify(restored)), 146071);
});

test('복원 시 식별자를 인용하고 잘못된 필드와 실제 중복 키를 거부한다', () => {
  const view = { schema: 'a`b', name: 'c`;--', kind: 'view' };
  const objects = restoreMysqlTables([
    { schema: 'a.b', name: 'c', kind: 'table' }, { schema: 'a', name: 'b.c', kind: 'table' },
    { schema: 'a', name: 'c', kind: 'table' }, { schema: 'a', name: '.bc', kind: 'table' },
    view, { ...view, kind: 'procedure' }, { ...view, kind: 'function' },
  ]);
  assert.equal(new Set(objects.map(object => object.key)).size, 7);
  assert.equal(objects[4].previewSql, 'SELECT * FROM `a``b`.`c``;--` LIMIT 500;');
  assert.ok(objects.slice(5).every(object => object.previewSql === undefined));
  const invalid = { code: 'INVALID_RESPONSE' };
  for (const patch of [{ schema: '' }, { name: 1 }, { name: '\0' }, { kind: 'other' }, { key: 'x' }, { previewSql: 'x' }]) {
    assert.throws(() => restoreMysqlTables([{ ...view, ...patch }]), invalid);
  }
  assert.throws(() => restoreMysqlTables([view, { ...view }]), invalid);
});

test('스키마 개수와 UTF-8 응답 크기 제한을 독립적으로 검사한다', async () => {
  const config = { ...remote, engine: 'mysql' as const, port: 3306, database: 'a' };
  const rows = Array.from({ length: 1001 }, (_, i) => ({ schema: 'a', name: String(i), kind: 'procedure' }));
  const schema = (catalog: typeof rows) => remoteJob({
    remote: config, action: 'schema', sql: '', write: false,
  }, mysqlFixture(catalog).load);
  const thousand = await schema(rows.slice(0, 1000));
  assert.ok(Array.isArray(thousand) && thousand.length === 1000);
  assert.ok(Buffer.byteLength(JSON.stringify(thousand)) < 96000);
  const limit = (error: unknown) => error instanceof Error && 'code' in error && error.code === 'SCHEMA_LIMIT';
  assert.ok(await schema(rows).then(() => false, limit));
  assert.throws(() => restoreMysqlTables(rows), limit);
  // 기본 배열 46891바이트에 각 49바이트, 앞 109개에 1바이트씩 더한다.
  const full = rows.slice(0, 1000).map((row, i) => ({
    ...row, name: '가'.repeat(16) + (i < 109 ? 'xx' : 'x') + row.name,
  }));
  assert.equal(Buffer.byteLength(JSON.stringify(await schema(full))), 96000);
  assert.equal(restoreMysqlTables(full).length, 1000);
  full[0].name += 'x';
  assert.equal(Buffer.byteLength(JSON.stringify(full)), 96001);
  assert.ok(await schema(full).then(() => false, limit));
  assert.throws(() => restoreMysqlTables(full), limit);
});

test('PostgreSQL 미지정 연결은 postgres를 사용하고 목록 조회 후 종료한다', async () => {
  const fixture = postgresFixture([], [{ name: 'fixture' }]);
  const config = remoteConfig({ ...remote, database: '' });
  assert.deepEqual(await remoteJob({ remote: config, action: 'databases', sql: '', write: false }, fixture.load), { ok: true, databases: ['fixture'] });
  assert.equal(fixture.options().database, 'postgres');
  assert.match(fixture.calls[0].text, /pg_database/i);
  assert.match(fixture.calls[0].text, /datallowconn.*has_database_privilege/i);
  assert.equal(fixture.closed(), true);
});

test('DB 목록 개수 또는 바이트 한도를 초과하면 불완전한 선택지를 반환하지 않는다', async () => {
  for (const rows of [Array.from({ length: 1001 }, (_, i) => ({ name: String(i) })),
    Array.from({ length: 400 }, (_, i) => ({ name: '가'.repeat(100) + i }))]) {
    const fixture = postgresFixture([], rows);
    assert.deepEqual(await remoteJob({ remote, action: 'databases', sql: '', write: false }, fixture.load),
      { ok: true, databases: [], databaseListUnavailable: true });
    assert.equal(fixture.closed(), true);
  }
});

test('PostgreSQL 조회는 검증 TLS·extended 모드·읽기 트랜잭션·행 제한을 사용', async () => {
  const fixture = postgresFixture(Array.from({ length: 510 }, (_value, index) => [index, null]));
  const result = await remoteJob({ remote, action: 'query', sql: 'SELECT value, empty FROM fixture', write: false }, fixture.load) as QueryResult;
  assert.equal(result.rows.length, 500); assert.equal(result.truncated, true);
  assert.equal(result.rows[0][1], null); assert.equal(fixture.closed(), true);
  assert.equal(fixture.options().ssl.rejectUnauthorized, true);
  assert.equal(fixture.calls[0].text, 'BEGIN READ ONLY');
  assert.equal(fixture.calls[1].queryMode, 'extended');
  assert.equal(fixture.calls.at(-1)?.text, 'ROLLBACK');
});

test('PostgreSQL 목록은 스키마·뷰·프로시저를 구분하고 식별자를 인용', async () => {
  const fixture = postgresFixture([], [{ key: '42', schema: 'my"schema', name: 'odd"table', kind: 'table' }, { key: '43', schema: 'public', name: 'routine(integer)', kind: 'procedure' }]);
  const objects = await remoteJob({ remote, action: 'schema', sql: '', write: false }, fixture.load) as Table[];
  assert.equal(objects[0].previewSql, 'SELECT * FROM "my""schema"."odd""table" LIMIT 500;');
  assert.equal(objects[1].previewSql, undefined);
  assert.equal(objects[0].key, 'table:42');
  assert.equal(objects[1].key, 'procedure:43');
  assert.match(fixture.calls[0].text, /pg_get_function_identity_arguments/);
  const definition = postgresFixture([], [{ definition: 'CREATE PROCEDURE fixture()' }]);
  assert.equal(await remoteJob({ remote, action: 'describe', sql: '', write: false, object: objects[1] }, definition.load), 'CREATE PROCEDURE fixture()');
  assert.deepEqual(definition.calls[0].values, ['43']);
  assert.match(definition.calls[0].text, /\$1::oid/);
});

test('MySQL와 MariaDB CALL은 여러 결과 집합·중복 열·큰 정수를 보존', async () => {
  for (const engine of ['mysql', 'mariadb'] as const) {
    const fixture = mysqlFixture();
    const result = await remoteJob({ remote: { ...remote, engine, port: 3306 }, action: 'query', sql: 'CALL fixture()', write: true }, fixture.load) as QueryResult;
    assert.deepEqual(result.columns, ['same', 'same']);
    assert.deepEqual(result.rows, [['9223372036854775807', null]]);
    assert.equal(result.additionalResults?.length, 2);
    assert.equal(result.additionalResults?.[1].changed, 2);
    assert.equal(fixture.options().multipleStatements, false);
    assert.equal(fixture.options().flags, '-LOCAL_FILES');
    assert.equal(fixture.options().ssl.verifyIdentity, true);
    assert.equal(fixture.options().ssl.rejectUnauthorized, true);
    assert.equal(fixture.closed(), true);
  }
});

test('MySQL 정의 조회는 종류 허용 목록과 인용을 사용하고 읽기 조회를 롤백', async () => {
  const fixture = mysqlFixture([{ 'Create Procedure': 'CREATE PROCEDURE fixture() SELECT 1' }]);
  const config = { ...remote, engine: 'mysql' as const, port: 3306 };
  const definition = await remoteJob({ remote: config, action: 'describe', sql: '', write: false, object: { name: 'proc`name', schema: 'db`name', kind: 'procedure', ddl: '' } }, fixture.load);
  assert.equal(definition, 'CREATE PROCEDURE fixture() SELECT 1');
  assert.equal(fixture.calls[0], 'SHOW CREATE PROCEDURE `db``name`.`proc``name`');
  const read = mysqlFixture();
  await remoteJob({ remote: config, action: 'query', sql: 'SELECT 1', write: false }, read.load);
  assert.deepEqual(read.calls, ['START TRANSACTION READ ONLY', 'SELECT 1', 'ROLLBACK']);
});

test('확인 없는 CALL·DELETE와 세션 제어 거부, 오류의 비밀번호 제거', async () => {
  for (const sql of ['CALL fixture()', 'DELETE FROM fixture', '/* header */ SET TRANSACTION READ WRITE', '/*! COMMIT */']) {
    const fixture = postgresFixture();
    await assert.rejects(remoteJob({ remote, action: 'query', sql, write: false }, fixture.load));
    assert.equal(fixture.calls.length, 0); assert.equal(fixture.closed(), true);
  }
  await assert.rejects(remoteJob({ remote, action: 'query', sql: 'COMMIT', write: true }, postgresFixture().load), /트랜잭션/);
  const failure = await remoteJob({ remote, action: 'schema', sql: '', write: false }, () => { throw Error('synthetic-marker'); }).catch(error => error);
  assert.ok(failure instanceof Error && 'code' in failure && failure.code === 'DRIVER_LOAD' && failure.message === '원격 DB 연결에 실패했습니다.');
});

test('빈 결과에서도 열 이름을 유지하고 문자열·응답 크기를 제한', async () => {
  const empty = await remoteJob({ remote, action: 'query', sql: 'SELECT 1 WHERE false', write: false }, postgresFixture([]).load) as QueryResult;
  assert.deepEqual(empty.columns, ['value', 'empty']); assert.equal(empty.rows.length, 0);
  const large = await remoteJob({ remote, action: 'query', sql: 'SELECT value, empty FROM fixture', write: false }, postgresFixture(Array.from({ length: 40 }, () => ['가'.repeat(5000), null])).load) as QueryResult;
  assert.equal(large.truncated, true); assert.ok(Buffer.byteLength(JSON.stringify(large.rows)) < 97000);
  // 행별 JSON 크기가 3200바이트인 30개를 채우고 다음 행은 제외한다.
  const rows = Array.from({ length: 31 }, () => ['x'.repeat(3191), null]);
  const bounded = await remoteJob({ remote, action: 'query', sql: 'SELECT value, empty FROM fixture', write: false }, postgresFixture(rows).load) as QueryResult;
  assert.equal(bounded.rows.length, 30);
  assert.equal(bounded.truncated, true);
  assert.equal(bounded.rows.reduce((sum, row) => sum + Buffer.byteLength(JSON.stringify(row)), 0), 96000);
});

test('원격 작업 취소와 잘못된 연결 입력을 서버 접근 전에 거부', async () => {
  const controller = new AbortController(); controller.abort();
  await assert.rejects(executeJob({ path: '', remote, action: 'schema', sql: '', write: false }, controller.signal), /취소/);
  const database = new DatabaseService();
  await assert.rejects(database.connect('panel', '', undefined, { ...remote, port: -1 }), /포트/);
  database.dispose();
});
