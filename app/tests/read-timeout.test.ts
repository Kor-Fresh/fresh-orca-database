import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readPreference, readSql } from '../src/views/read-timeout.ts';
import { readJobs } from '../src/utils/read-jobs.ts';
import { DatabaseService, ReadTimeoutError, executeJob } from '../src/utils/database.ts';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import type { QueryResult } from '../src/protocol.ts';

const input = { connectionId:'id', sql:'SELECT 1' };
test('실제 워커 타이머는 읽기 300초와 쓰기 10초에서 모의 자식을 종료한다', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  let kills = 0;
  const original = childProcess.spawn;
  childProcess.spawn = (() => Object.assign(new EventEmitter(), {
    stdin:new PassThrough(), stdout:new PassThrough(), stderr:new PassThrough(),
    exitCode:null, kill:() => { kills++; }
  })) as unknown as typeof original;
  syncBuiltinESMExports();
  try {
    const job = { path:'',sql:input.sql,action:'query' as const };
    const read = executeJob({...job,write:false});
    t.mock.timers.tick(299999);
    assert.equal(kills,0);
    t.mock.timers.tick(1);
    await assert.rejects(read,ReadTimeoutError);
    const write = executeJob({...job,write:true});
    t.mock.timers.tick(10000);
    await assert.rejects(write,/10초.*쓰기/);
    assert.equal(kills,2);
  } finally {
    childProcess.spawn = original;
    syncBuiltinESMExports();
  }
});
const reply = { columns:[], rows:[], elapsedMs:0, readOnly:true, truncated:false, changed:0 };

test('조회 설정 기본·양끝·재개방·복원·잘못된 값과 저장 실패', async () => {
  let stored: unknown = null, fail = false;
  const storage = { get:async () => stored, set:async (_:string,v:number) => { if (!fail) stored = v; } };
  const settings = readPreference(storage);
  await settings.ready;
  assert.equal(settings.seconds,300);
  for (const value of [1,3600,75]) {
    await settings.save(value);
    const reopened = readPreference(storage);
    await reopened.ready;
    assert.equal(reopened.seconds,value);
  }
  for (const n of [0,3601,1.5,NaN,Infinity]) await assert.rejects(settings.save(n));
  fail = true;
  await assert.rejects(settings.save(300));
  assert.equal(settings.seconds,75);
  fail = false;
  await settings.save(300);
  assert.equal(stored,300);
});

test('합성 75초 조회는 SQL을 한 번만 전송하고 각 RPC는 상한 이내다', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const db = new DatabaseService();
  const query = t.mock.method(db,'query',async () => new Promise<QueryResult>(resolve => setTimeout(() => resolve(reply),75000)));
  t.mock.method(db,'isCurrent',() => true);
  const jobs = readJobs(db);
  const signal = new AbortController().signal;
  const pending = readSql(input,300,() => true,(payload,options) => {
    assert.ok(options.timeoutMs > 15000 && options.timeoutMs <= 120000);
    return jobs.request('panel',payload,signal);
  });
  for (let i = 0; i < 5; i++) {
    t.mock.timers.tick(15000);
    await new Promise<void>(done => setImmediate(done));
  }
  assert.deepEqual(await pending,reply);
  assert.equal(query.mock.callCount(),1);
  assert.equal(query.mock.calls[0].arguments[4],300);
});

test('조회 제한·취소·늦은 응답·범위 오류를 격리한다', async t => {
  const db = new DatabaseService();
  const jobs = readJobs(db);
  const signal = new AbortController().signal;
  const query = t.mock.method(db,'query',async () => { throw new ReadTimeoutError(); });
  for (const timeoutSeconds of [0,1.5,3601]) await assert.rejects(jobs.request('p',{...input,timeoutSeconds},signal));
  assert.equal(query.mock.callCount(),0);
  await assert.rejects(readSql(input,1,() => true,payload => jobs.request('p',payload,signal)),/조회 제한 시간 1초를 초과했습니다\.$/);
  let release!: (result:QueryResult) => void;
  query.mock.mockImplementation(async () => new Promise<QueryResult>(resolve => { release = resolve; }));
  const waiting = jobs.request('p',{...input,timeoutSeconds:3600},signal);
  jobs.cancel('p');
  assert.ok(query.mock.calls[1].arguments[3]?.aborted);
  release(reply);
  await assert.rejects(waiting,/취소/);
});

test('쓰기 승인 만료와 조회 기본값을 분리한다', async () => {
  const db = new DatabaseService();
  db['sessions'].set('p',{ info:{ id:'id',label:'',demo:false,tables:[] }, path:'',readOnly:false,used:Date.now() });
  const start = Date.now();
  const ticket = db.prepareWrite('p','id','DELETE FROM t');
  assert.ok(ticket.expiresAt >= start + 60000 && ticket.expiresAt <= Date.now() + 60000);
  db.dispose();
});
