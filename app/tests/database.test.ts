import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { DatabaseService, executeJob } from '../src/utils/database.ts';
import { toCsv } from '../src/utils/csv.ts';
import type { QueryResult } from '../src/protocol.ts';

test('샘플 조회, 읽기 보호, 문자열 내부 구분자와 여러 문장 거부', async () => {
  const service = new DatabaseService();
  const connection = await service.connect('panel-a', '');
  assert.equal(connection.tables.length, 2);
  const result = await service.query('panel-a', connection.id, 'SELECT * FROM products');
  assert.equal(result.rows.length, 4);
  assert.equal(result.readOnly, true);
  await assert.rejects(service.query('panel-a', connection.id, 'DELETE FROM products'));
  await assert.rejects(service.query('panel-a', connection.id, 'SELECT 1; DELETE FROM products;'));
  assert.equal((await service.query('panel-a', connection.id, "SELECT ';' AS value; -- comment")).rows[0][0], ';');
  assert.throws(() => service.prepareWrite('panel-a', connection.id, 'DELETE FROM products'));
  service.dispose();
});

test('실제 파일 쓰기는 패널에 묶인 일회용 토큰만 허용하고 외래키를 보존', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'orca-db-case-'));
  const path = join(folder, 'data.sqlite');
  const fixture = new DatabaseSync(path);
  fixture.exec('CREATE TABLE parents(id INTEGER PRIMARY KEY); INSERT INTO parents VALUES(1); CREATE TABLE children(parent_id INTEGER REFERENCES parents(id));'); fixture.close();
  const service = new DatabaseService();
  try {
    const first = await service.connect('panel-a', path, undefined, undefined, false);
    const second = await service.connect('panel-b', path);
    assert.throws(() => service.prepareWrite('panel-b', second.id, 'DELETE FROM parents'), /읽기 전용/);
    await assert.rejects(service.query('panel-b', first.id, 'SELECT 1'));
    await assert.rejects(service.query('panel-a', first.id, 'DELETE FROM parents'));
    const ticket = service.prepareWrite('panel-a', first.id, 'INSERT INTO children VALUES(1)');
    await assert.rejects(service.commitWrite('panel-b', ticket.token));
    assert.equal((await service.commitWrite('panel-a', ticket.token)).changed, 1);
    await assert.rejects(service.commitWrite('panel-a', ticket.token));
    const invalid = service.prepareWrite('panel-a', first.id, 'INSERT INTO children VALUES(99)');
    await assert.rejects(service.commitWrite('panel-a', invalid.token));
    const multi = service.prepareWrite('panel-a', first.id, 'DELETE FROM children; DELETE FROM parents;');
    await assert.rejects(service.commitWrite('panel-a', multi.token));
    assert.equal((await service.query('panel-a', first.id, 'SELECT COUNT(*) AS count FROM children')).rows[0][0], '1');
    const stale = service.prepareWrite('panel-a', first.id, 'DELETE FROM children');
    await service.connect('panel-a', path, undefined, undefined, true);
    await assert.rejects(service.commitWrite('panel-a', stale.token), /읽기 전용/);
    const reopened = await service.connect('panel-a', path, undefined, undefined, false);
    await assert.rejects(service.commitWrite('panel-a', stale.token), /유효하지/);
    const fresh = service.prepareWrite('panel-a', reopened.id, 'DELETE FROM children');
    assert.equal((await service.commitWrite('panel-a', fresh.token)).changed, 1);
    await assert.rejects(service.commitWrite('panel-a', fresh.token), /유효하지/);
  } finally { service.dispose(); rmSync(folder, { recursive: true, force: true }); }
});

test('결과 한도, NULL, 큰 정수, 중복 열, 취소 처리', async () => {
  const input = { path: '', write: false, sql: 'WITH RECURSIVE seq(value) AS (SELECT 1 UNION ALL SELECT value+1 FROM seq WHERE value<600) SELECT value FROM seq' };
  const result = await executeJob<QueryResult>(input);
  assert.equal(result.rows.length, 500); assert.equal(result.truncated, true);
  const values = await executeJob<QueryResult>({ ...input, sql: 'SELECT NULL AS empty, 9223372036854775807 AS big' });
  assert.equal(values.rows[0][0], null); assert.equal(values.rows[0][1], '9223372036854775807');
  await assert.rejects(executeJob({ ...input, sql: 'SELECT 1 AS same, 2 AS same' }));
  const controller = new AbortController(); controller.abort();
  await assert.rejects(executeJob(input, controller.signal), /취소/);
  await assert.rejects(executeJob({ ...input, sql: 'WITH RECURSIVE seq(value) AS (SELECT 1 UNION ALL SELECT value+1 FROM seq) SELECT sum(value) FROM seq' }, undefined, undefined, 500), /제한 시간/);
});

test('CSV 인용부호와 수식 삽입 방지', () => {
  const result: QueryResult = { columns: ['name'], rows: [['a,"b"\nnext'], ['=1+1'], [null]], elapsedMs: 0, truncated: false, changed: 0, readOnly: true };
  assert.equal(toCsv(result), '\uFEFF"name"\r\n"a,""b""\nnext"\r\n"\'=1+1"\r\n""');
});
