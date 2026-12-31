import { execFile } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { createServer } from 'node:net';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import type { OrcaWorkerApi } from 'orca/worker';
import { autoGitKey, gitAttemptKey, type GitAction, type GitState } from '../protocol.ts';

const repo = 'Kor-Fresh/fresh-orca-database';
const key = 'kor-fresh.fresh-orca-database';
const url = 'https://github.com/' + repo;
const sha = /^[a-f0-9]{40}$/;
const version = /^(?:0|[1-9]\d{0,9})(?:\.(?:0|[1-9]\d{0,9})){2}$/;
const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
type Target = {version:string; commit:string};
type Services = {
  lock:()=>Promise<()=>void>;
  installed:(signal:AbortSignal)=>Promise<Target>;
  latest:(signal:AbortSignal)=>Promise<Target|null>;
  install:(commit:string)=>Promise<'approval'|'submitted'>;
};

// 같은 PC에서 워커가 겹쳐도 하나만 진입한다. 프로세스 종료 후에는 별도 제출 기록으로 보호한다.
function lock() {
  return new Promise<()=>void>((resolve,reject)=>{
    const server = createServer(socket=>socket.destroy());
    server.once('error',reject);
    server.listen('\\\\.\\pipe\\kor-fresh.fresh-orca-database.git-update',()=>resolve(()=>server.close()));
  });
}

function requireValid(ok:unknown): asserts ok { if (!ok) throw Error('갱신 검증 실패'); }

// 설치 폴더의 로컬 호스트와 배포된 CLI만 사용한다. 셸·원격 페어링·승인 인수는 사용하지 않는다.
async function cli(args:string[]) {
  const plugins = dirname(dirname(root));
  requireValid(process.platform === 'win32' && basename(dirname(root)) === key && basename(plugins) === 'plugins');
  const exe = join(process.env.LOCALAPPDATA ?? '', 'Programs','Orca','resources','bin','orca.exe');
  requireValid(/^[a-z]:\\/i.test(exe) && realpathSync.native(exe).toLowerCase() === exe.toLowerCase() &&
    (!process.env.ORCA_CLI_COMMAND || process.env.ORCA_CLI_COMMAND.toLowerCase() === exe.toLowerCase()));
  const env = Object.fromEntries(Object.entries(process.env).filter(([name])=>!/^ORCA_|^NODE_OPTIONS$|^NODE_PATH$/i.test(name)));
  env.ORCA_USER_DATA_PATH = dirname(plugins);
  return new Promise<any>((resolve,reject)=>{
    const environment = args[0]==='inspect' ? [] : ['--environment','local'];
    execFile(exe,['plugin',...args,...environment,'--json'],{
      env,windowsHide:true,shell:false,timeout:30000,maxBuffer:4*1024*1024,encoding:'utf8'
    },(error,stdout)=>{
      try {
        const data = JSON.parse(stdout);
        if (error?.code === 3 && ['approval_required','approval_stale'].includes(data.error?.code)) return resolve('approval');
        requireValid(!error && data.ok === true && data.result);
        resolve(data.result);
      } catch { reject(Error('CLI 결과 미확인')); }
    });
  });
}

async function github(path:string,signal:AbortSignal) {
  const response = await fetch('https://api.github.com/repos/'+repo+'/'+path,{
    redirect:'error',credentials:'omit',signal,headers:{'User-Agent':'fresh-orca-database',Accept:'application/vnd.github+json'}
  });
  requireValid(response.status===200 && response.body);
  const reader = response.body.getReader();
  const chunks:Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const {done,value} = await reader.read();
    if (done) return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    size += value.length;
    if (size>1024*1024) { await reader.cancel(); throw Error(); }
    chunks.push(value);
  }
}

export function gitServices(run=cli,get=github,manifest=JSON.parse(readFileSync(join(root,'orca-plugin.json'),'utf8'))):Services {
  async function tagCommit(tag:string,signal:AbortSignal) {
    let {object} = await get('git/ref/tags/'+tag,signal);
    if (object.type==='tag' && typeof object.sha==='string' && sha.test(object.sha)) {
      ({object}=await get('git/tags/'+object.sha,signal));
    }
    requireValid(object.type==='commit' && typeof object.sha==='string' && sha.test(object.sha));
    return object.sha as string;
  }
  return {
    lock,
    async installed(signal) {
      const matches = (await run(['list'])).plugins.filter((p:{pluginKey:string})=>p.pluginKey===key);
      const p = matches[0], s = p?.source;
      requireValid(manifest.id==='fresh-orca-database' && matches.length===1 && p.isDev===false && p.needsReconsent===false && p.status==='running' &&
        p.execution==='trusted-worker' && s?.kind==='git' && !('marketplace' in s) &&
        [url,url+'.git'].includes(s.url) && typeof s.resolvedCommit==='string' && sha.test(s.resolvedCommit) &&
        typeof s.contentHash==='string' && /^[a-f0-9]{64}$/.test(s.contentHash) &&
        typeof p.version==='string' && version.test(p.version) && p.version===manifest.version);
      const tag = 'v'+p.version;
      if ('ref' in s) {
        requireValid(s.ref===tag || s.ref===s.resolvedCommit);
      } else {
        // 목록이 ref 자체를 생략한 경우에만 원본 URL과 공식 태그로 설치 커밋을 재확인한다.
        requireValid([url,url+'.git'].includes(s.reference) && Array.isArray(p.capabilities) &&
          isDeepStrictEqual(p.capabilities.map((c:{kind:string})=>c.kind).sort(),['secrets:own','storage:own']) &&
          isDeepStrictEqual(manifest.capabilities,[{kind:'storage:own'},{kind:'secrets:own'}]) &&
          manifest.execution===p.execution && await tagCommit(tag,signal)===s.resolvedCommit);
      }
      const inspection = await run(['inspect',root]);
      requireValid(inspection.valid===true && inspection.contentHash===s.contentHash);
      return {version:p.version,commit:s.resolvedCommit};
    },
    async latest(signal) {
      const release = await get('releases/latest',signal);
      const tag = release.tag_name;
      requireValid(typeof tag==='string' && tag.startsWith('v') && version.test(tag.slice(1)) &&
        release.draft===false && release.prerelease===false && release.html_url===url+'/releases/tag/'+tag);
      const next = tag.slice(1);
      const parts = manifest.version.split('.').map(Number);
      const diff = next.split('.').map((n,i)=>Number(n)-parts[i]).find(n=>n!==0);
      if (!diff || diff<0) return null;
      const commit = await tagCommit(tag,signal);
      requireValid(!sha.test(release.target_commitish) || release.target_commitish===commit);
      const data = await get('contents/orca-plugin.json?ref='+commit,signal);
      const candidate = JSON.parse(Buffer.from(data.content,'base64').toString('utf8'));
      if (!isDeepStrictEqual({...manifest,version:next},candidate)) throw new ReviewRequired();
      return {version:next,commit};
    },
    async install(commit) {
      requireValid(sha.test(commit));
      return await run(['install',repo+'@'+commit])==='approval' ? 'approval' : 'submitted';
    }
  };
}

class ReviewRequired extends Error {}

export function gitUpdater(storage:Pick<OrcaWorkerApi['storage'],'get'|'set'>,busy:()=>boolean,io:Services) {
  let active:AbortController|undefined, submitting=false, changing=false;
  const enabled = async()=>await storage.get(autoGitKey)===true;
  async function request(action:GitAction,signal:AbortSignal):Promise<GitState> {
    let on = false;
    const state = (status:GitState['status'],v?:string):GitState=>({enabled:on,status,...(v?{version:v}:{})});
    if (action==='disable' && !submitting) active?.abort();
    if (action==='disable') {
      try { await storage.set(autoGitKey,false); return state(await enabled()?'failed':submitting?'unknown':'off'); }
      catch { return state('failed'); }
    }
    if (active) return state('busy');
    const controller = active = new AbortController();
    const stop = AbortSignal.any([signal,controller.signal,AbortSignal.timeout(60000)]);
    let unlock:(()=>void)|undefined;
    try {
      on = await enabled();
      if (action==='auto' && !on) return state('off');
      if (!['auto','read','install','enable'].includes(action)) return state('blocked');
      try { unlock = await io.lock(); } catch { return state('busy'); }
      const before = await io.installed(stop);
      const attempt = await storage.get(gitAttemptKey);
      if (attempt!==null) {
        if (!isDeepStrictEqual(attempt,before)) return state('unknown');
        if (action==='read') return state('loaded',before.version);
      }
      if (action==='read') return state('ready',before.version);
      if (stop.aborted) return state('off');
      if (action==='enable') {
        await storage.set(autoGitKey,true);
        on = await enabled();
        if (stop.aborted) { await storage.set(autoGitKey,false); return state('off'); }
        if (!on) return state('failed');
      }
      if (busy()) return state('busy');
      const next = await io.latest(stop);
      if (!next) return state('current',before.version);
      if (next.commit===before.commit) return state('blocked');
      if (stop.aborted || busy()) return state('busy');
      changing=true;
      if (!isDeepStrictEqual(before,await io.installed(stop)) || !isDeepStrictEqual(attempt,await storage.get(gitAttemptKey))) return state('blocked');
      if (action!=='install' && !await enabled()) return state('off');
      if (stop.aborted || busy()) return state('busy');
      // 먼저 기록한 후에는 결과 유실 시에도 재제출하지 않는다. 새 워커의 실행본 대조만 완료로 인정한다.
      await storage.set(gitAttemptKey,next);
      if (!isDeepStrictEqual(await storage.get(gitAttemptKey),next) || stop.aborted || busy() ||
          (action!=='install' && !await enabled()) || stop.aborted || busy()) return state('unknown');
      submitting=true;
      return state(await io.install(next.commit),next.version);
    } catch (error) { return state(error instanceof ReviewRequired?'approval':submitting?'unknown':changing?'failed':'blocked'); }
    finally { unlock?.(); active=undefined; changing=false; submitting=false; }
  }
  return {request,locked:()=>changing,dispose:()=>active?.abort()};
}
