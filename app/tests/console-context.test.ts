import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { consoleTarget } from '../src/views/console-target.ts';
import { DatabaseService } from '../src/utils/database.ts';
import { remoteJob } from '../src/utils/remote-job.ts';
import { readJobs } from '../src/utils/read-jobs.ts';
import type { Table, RemoteConnection, QueryResult } from '../src/protocol.ts';

const remote: RemoteConnection = { engine:'mariadb',host:'mock.invalid',user:'mock',port:3306,tls:true,password:'' };
const source = {sourceId:randomUUID(),documentId:randomUUID()};
const tables: Table[] = ['a','a','b'].map((schema,i) => ({ name:String(i),schema,kind:'table',ddl:'' }));
const sql = '# 설명;\n/* 주석 */ SELECT * FROM demo';
const hooks = (db:DatabaseService) => db as unknown as {
  loadTables: DatabaseService['loadTables']; run: DatabaseService['run'];
};

test('만료된 임시 연결과 교체 뒤 늦은 결과를 거부한다', async t => {
  const db = new DatabaseService();
  t.mock.method(hooks(db),'loadTables',async () => tables);
  const login = () => db.connect('p','',undefined,remote,true,undefined,{...source,generation:1,confirmed:true});
  const first = await login();
  db['sessions'].get('p')!.used -= 1800001;
  await assert.rejects(db.query('p',first.id,sql),/만료/);
  const next = await login();
  let release!: () => void;
  t.mock.method(hooks(db),'run',() => new Promise<void>(done => { release=done; }));
  const pending = readJobs(db).request('p',{connectionId:next.id,sql},new AbortController().signal);
  await login();
  release();
  await assert.rejects(pending,/연결이 변경/);
  db.dispose();
});

test('새 콘솔은 단일 DB와 명시 선택만 승계하고 다른 방언에 적용하지 않는다', () => {
  const target = consoleTarget(source.sourceId,remote,tables.slice(0,2));
  assert.equal(target?.database,'a');
  assert.equal(consoleTarget(source.sourceId,remote,tables),undefined);
  assert.equal(consoleTarget(source.sourceId,remote,tables,'b')?.database,'b');
  assert.equal(consoleTarget(source.sourceId,{...remote,database:'a'},tables,'b')?.database,'a');
  assert.equal(consoleTarget(source.sourceId,{...remote,engine:'postgres'},tables,'b'),undefined);
  assert.equal(target?.database,'a');
});

test('매 작업의 드라이버에 DB를 넘기고 원문과 결과 한도를 유지한다', async t => {
  const db = new DatabaseService();
  t.mock.method(hooks(db),'loadTables',async () => tables);
  const info = await db.connect('p','',undefined,remote,false,undefined,undefined,source);
  const target = consoleTarget(source.sourceId,remote,tables,'a')!;
  let calls = 0;
  const load = () => ({ createConnection(options: {database:string}) {
    assert.equal(options.database,'a');
    return { on() {}, connect(done:()=>void) { done(); }, destroy() {},
      promise:() => ({execute:async () => [[]]}),
      query(input:{sql:string;timeout:number}) {
        calls++;
        assert.equal(input.sql,sql);
        assert.equal(input.timeout,75000);
        const events = new EventEmitter();
        queueMicrotask(() => {
          for (let i=0;i<501;i++) events.emit('result',[i]);
          events.emit('end');
        });
        return events;
      }
    };
  } });
  t.mock.method(hooks(db),'run',async (_session:unknown,text:string,write:boolean,_signal:unknown,timeoutSeconds:number,database:string) =>
    remoteJob({remote:{...remote,database},sql:text,action:'query',write,timeoutSeconds},load));
  const result: QueryResult = await db.query('p',info.id,sql,undefined,75,target);
  assert.equal(result.rows.length,500);
  assert.ok(result.truncated);
  for (const wrong of [{...target,sourceId:randomUUID()},{...target,database:'other'}]) {
    await assert.rejects(db.query('p',info.id,sql,undefined,75,wrong));
  }
  const ticket = db.prepareWrite('p',info.id,'DELETE FROM demo',target);
  assert.ok(ticket.label.endsWith('/a'));
  const second = await db.connect('p','',undefined,remote,false,undefined,undefined,{...source,sourceId:randomUUID()});
  await assert.rejects(db.commitWrite('p',ticket.token));
  await assert.rejects(db.query('p',info.id,sql,undefined,75,target));
  await assert.rejects(db.query('p',second.id,sql,undefined,75,target));
  assert.equal(calls,1);
  db.dispose();
});
