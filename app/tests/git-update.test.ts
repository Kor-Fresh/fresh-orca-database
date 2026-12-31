import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {gitServices,gitUpdater} from '../src/utils/git-update.ts';
import {autoGitKey,gitAttemptKey,type GitAction} from '../src/protocol.ts';

const repo='Kor-Fresh/fresh-orca-database', url='https://github.com/'+repo;
const current=JSON.parse(readFileSync(new URL('../orca-plugin.json',import.meta.url),'utf8'));
const old={...current,version:'0.3.2'}, next={...current,version:'0.3.3'};
const commit='62e102bc75579e34b0ef392d632b1d4670064d14', prior='001ddcc0b0bb93b4f42393ed009266262d59183e';
function fixture() {
  const data=new Map();
  const storage={get:async(k:string)=>data.get(k)??null,set:async(k:string,v:unknown)=>{data.set(k,v);}};
  const source={kind:'git',url,reference:url,ref:'v0.3.2',resolvedCommit:prior,contentHash:'a'.repeat(64)};
  const capabilities=current.capabilities.map(({kind}:{kind:string})=>({kind,description:kind}));
  const plugin={pluginKey:'kor-fresh.fresh-orca-database',source,capabilities,version:old.version,status:'running',isDev:false,needsReconsent:false,execution:'trusted-worker'};
  const args:string[][]=[];
  const hooks={busy:false,locked:false,offline:false,manifest:next,install:async():Promise<unknown>=>({}),wait:async()=>{}};
  async function run(cmd:string[]) {
    if (cmd[0]==='list') return {plugins:[plugin]};
    if (cmd[0]==='inspect') return {valid:true,contentHash:'a'.repeat(64)};
    args.push(cmd);
    return hooks.install();
  }
  async function get(path:string) {
    if (hooks.offline) throw Error();
    if (path==='git/ref/tags/v0.3.2') return {object:{type:'commit',sha:prior}};
    if (path==='git/ref/tags/v0.3.4') return {object:{type:'commit',sha:'75ae45049fcb2d97410782a71483a80bf8694546'}};
    if (path==='releases/latest') {
      await hooks.wait();
      return {tag_name:'v0.3.3',draft:false,prerelease:false,html_url:url+'/releases/tag/v0.3.3'};
    }
    if (path==='git/ref/tags/v0.3.3') return {object:{type:'commit',sha:commit}};
    assert.equal(path,'contents/orca-plugin.json?ref='+commit);
    return {content:Buffer.from(JSON.stringify(hooks.manifest)).toString('base64')};
  }
  function start(manifest=old) {
    const io=gitServices(run,get,manifest);
    io.lock=async()=>{
      if (hooks.locked) throw Error();
      hooks.locked=true;
      return ()=>{hooks.locked=false;};
    };
    const updater=gitUpdater(storage,()=>hooks.busy,io);
    return async(action:GitAction)=>(await updater.request(action,new AbortController().signal)).status;
  }
  return {start,hooks,args,plugin,source,data};
}

function omittedRef() {
  const f=fixture();
  Reflect.deleteProperty(f.source,'ref');
  f.source.resolvedCommit='75ae45049fcb2d97410782a71483a80bf8694546';
  f.plugin.version='0.3.4';
  return {...f,call:f.start({...current,version:'0.3.4'})};
}

for (const action of ['auto','install'] as const) {
  test('공식 목록에서 ref를 생략한 v0.3.4 설치 검증 '+action,async()=>{
    const {data,call,args}=omittedRef();
    data.set(autoGitKey,true);
    assert.equal(await call(action),'current');
    assert.equal(args.length,0);
  });
}

test('ref 생략 설치에서 고정 커밋 제출 후 재기동해 태그와 실행본을 다시 검증한다',async()=>{
  const {source,plugin,start,args}=fixture();
  Reflect.deleteProperty(source,'ref');
  assert.equal(await start()('install'),'submitted');
  assert.deepEqual(args,[['install',repo+'@'+commit]]);
  assert.equal(await start()('install'),'unknown');
  plugin.version=next.version;
  assert.equal(await start(next)('read'),'blocked');
  source.resolvedCommit=commit;
  assert.equal(await start(next)('read'),'loaded');
  assert.equal(args.length,1);
});

test('명시한 잘못된 ref는 태그 대조로 구제하지 않는다',async()=>{
  for (const ref of [undefined,null,'','main','v0.3.3','f'.repeat(40)]) {
    const {source,call,args}=omittedRef();
    Object.assign(source,{ref});
    assert.equal(await call('install'),'blocked');
    assert.equal(args.length,0);
  }
});

test('ref 생략 시 출처·커밋·설치 해시·권한·태그 조회 실패는 모두 차단한다',async()=>{
  for (const patch of [{url:url+'-other'},{reference:url+'@main'},{reference:null},{marketplace:{}},
    {resolvedCommit:prior},{contentHash:'b'.repeat(64)}]) {
    const {source,call,args}=omittedRef();
    Object.assign(source,patch);
    assert.equal(await call('install'),'blocked');
    assert.equal(args.length,0);
  }
  for (const patch of [{needsReconsent:true},{capabilities:[]},{capabilities:undefined},
    {capabilities:[{kind:'storage:own'},{kind:'other'}]},{execution:'other'}]) {
    const {plugin,call}=omittedRef();
    Object.assign(plugin,patch);
    assert.equal(await call('read'),'blocked');
  }
  const {hooks,call}=omittedRef();
  hooks.offline=true;
  assert.equal(await call('read'),'blocked');
});

test('기본 꺼짐과 사용 중 보류, 고정 커밋 제출 및 재기동 후 실행 상태 대조',async()=>{
  const {start,hooks,args,plugin,source,data}=fixture();
  const call=start();
  assert.equal(await call('auto'),'off');
  hooks.busy=true;
  assert.equal(await call('enable'),'busy');
  assert.equal(args.length,0);
  hooks.busy=false;
  assert.equal(await call('auto'),'submitted');
  assert.deepEqual(args,[['install',repo+'@'+commit]]);
  assert.equal(await start()('install'),'unknown');
  assert.equal(args.length,1);
  plugin.version=next.version;
  source.ref=source.resolvedCommit=commit;
  plugin.status='idle';
  assert.equal(await start(next)('read'),'blocked');
  plugin.status='running';
  assert.equal(await start(next)('read'),'loaded');
  assert.equal(await start(next)('disable'),'off');
  assert.equal(data.get(autoGitKey),false);
});

test('카탈로그·타 출처·권한 변경과 승인 대기는 자동 승인하지 않는다',async()=>{
  const {start,hooks,args,plugin,source}=fixture();
  Object.assign(source,{marketplace:{}});
  assert.equal(await start()('enable'),'blocked');
  Reflect.deleteProperty(source,'marketplace');
  source.url+='-other';
  assert.equal(await start()('install'),'blocked');
  source.url=url;
  plugin.needsReconsent=true;
  assert.equal(await start()('install'),'blocked');
  plugin.needsReconsent=false;
  hooks.manifest={...next,capabilities:[]};
  assert.equal(await start()('install'),'approval');
  assert.equal(args.length,0);
  hooks.manifest=next;
  hooks.install=async()=>'approval';
  assert.equal(await start()('install'),'approval');
  assert.equal(await start()('install'),'unknown');
  assert.equal(args.length,1);
});

test('다른 워커와 동시 진입 및 확인 중 해제는 제출하지 않는다',async()=>{
  const {start,hooks,args,data}=fixture();
  const a=start(),b=start();
  let release!:()=>void,notify!:()=>void;
  const held=new Promise<void>(resolve=>{release=resolve;});
  const entered=new Promise<void>(resolve=>{notify=resolve;});
  hooks.wait=()=>{notify();return held;};
  const pending=a('enable');
  await entered;
  assert.equal(await b('install'),'busy');
  assert.equal(await a('disable'),'off');
  release();
  await pending;
  assert.equal(data.has(gitAttemptKey),false);
  assert.equal(args.length,0);
});

test('응답이 유실되면 다른 워커에서도 동일 대상을 자동 재제출하지 않는다',async()=>{
  const {start,hooks,args}=fixture();
  hooks.install=async()=>{throw Error();};
  assert.equal(await start()('enable'),'unknown');
  assert.equal(await start()('auto'),'unknown');
  assert.equal(args.length,1);
});
