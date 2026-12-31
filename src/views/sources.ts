import { credentialBindingText, type RemoveUnusedCredentialInput as Retired, type RemoteConnection } from '../protocol.ts';

export type Profile = { id: string; name: string; path: string; readonly readOnly: boolean; remote?: Omit<RemoteConnection, 'password'> };
export type Source = Pick<Profile, 'id' | 'name' | 'readOnly'> & (
  { driver: 'sqlite'; path: string } |
  { driver: RemoteConnection['engine']; host: string; port: number; user: string; database?: string; tls: boolean; verifyCertificate?: boolean; credentialRef?: string; credentialCaHash?: string }
);
type Result = { ok: true; sources: Source[] } | { ok: false; code: 'INVALID_SOURCE' | 'NOT_FOUND' | 'STORAGE_ERROR' | 'CONFLICT'; uncertain?: boolean };
export const prefix = 'database.source.v1.';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function validRef(value: unknown): value is string {
  return typeof value === 'string' && uuid.test(value);
}
function text(value: unknown, limit: number): value is string {
  return typeof value === 'string' && !!value.trim() && value.length <= limit && !/[\0\r\n]/.test(value);
}
function valid(value: unknown, id: string): value is Source {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const s = value as Record<string, unknown>;
  if (s.id !== id || !uuid.test(id) || !text(s.name,100) || typeof s.readOnly !== 'boolean') return false;
  const base = ['id','name','driver','readOnly'];
  if (s.driver === 'sqlite') {
    return Object.keys(s).every(k => [...base,'path'].includes(k)) &&
      text(s.path,4096) && /^(?:[a-z]:[\\/]|\/|\\\\)/i.test(s.path);
  }
  return Object.keys(s).every(k => [...base,'host','port','user','database','tls','verifyCertificate','credentialRef','credentialCaHash'].includes(k)) &&
    (!('credentialRef' in s) || validRef(s.credentialRef)) &&
    (!('credentialCaHash' in s) || (validRef(s.credentialRef) && typeof s.credentialCaHash === 'string' && /^[a-f0-9]{64}$/.test(s.credentialCaHash))) &&
    (!('verifyCertificate' in s) || typeof s.verifyCertificate === 'boolean') &&
    (s.driver === 'postgres' || s.driver === 'mysql' || s.driver === 'mariadb') &&
    text(s.host,253) && /^[a-zA-Z0-9.:_-]+$/.test(s.host) && typeof s.tls === 'boolean' &&
    typeof s.port === 'number' && Number.isInteger(s.port) && s.port > 0 && s.port <= 65535 &&
    text(s.user,128) && (!('database' in s) || text(s.database,128));
}

// 폼 전체를 복사하지 않고 저장이 허용된 필드만 구성한다.
export function sourceOf(profile: Profile): Source {
  const { id, name, readOnly, remote } = profile;
  if (!remote) return {id,name,readOnly,driver:'sqlite',path:profile.path};
  const {engine,host,port,user,database,tls} = remote;
  return {id,name,readOnly,driver:engine,host,port,user,tls,verifyCertificate:remote.verifyCertificate ?? true,...(database ? {database} : {})};
}
export function restore(s: Source): Profile {
  const {id,name,readOnly} = s;
  if (s.driver === 'sqlite') return {id,name,readOnly,path:s.path};
  const {driver,host,port,user,database,tls} = s;
  // 검증 옵션이 없던 구버전 프로필은 기존 인증서 검증 정책을 유지한다.
  return {id,name,readOnly,path:'',remote:{engine:driver,host,port,...(database ? {database} : {}),user,tls,verifyCertificate:s.verifyCertificate ?? true}};
}
export function sameSettings(a: Source, b: Source) {
  return JSON.stringify(sourceOf(restore(a))) === JSON.stringify(sourceOf(restore(b)));
}
export function same(a: Source, b: Source) {
  return sameSettings(a,b) && (a.driver === 'sqlite' || (b.driver !== 'sqlite' &&
    a.credentialRef === b.credentialRef && a.credentialCaHash === b.credentialCaHash));
}
export async function caHash(profile: Profile) {
  const ca = profile.remote?.ca;
  if (!ca) return undefined;
  return sha256(ca);
}
async function sha256(text: string) {
  const hash = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
  return Array.from(new Uint8Array(hash),byte => byte.toString(16).padStart(2,'0')).join('');
}
// 참조는 저장된 원본에서만 가져온다. 이름 변경은 접속 대상에 영향을 주지 않는다.
export async function matchingRef(profile: Profile, saved?: Source) {
  if (!saved || saved.driver === 'sqlite' || !saved.credentialRef ||
      !sameSettings({...saved,name:profile.name},sourceOf(profile))) return undefined;
  return saved.credentialCaHash === await caHash(profile) ? saved.credentialRef : undefined;
}
export async function list(): Promise<Result> {
  try {
    const keys = (await orca.storage.keys()).filter(k => k.startsWith(prefix) && uuid.test(k.slice(prefix.length)));
    const rows = await Promise.all(keys.map(async key => {
      const value = await orca.storage.get(key);
      return valid(value,key.slice(prefix.length)) ? value : null;
    }));
    return {ok:true,sources:rows.filter((s): s is Source => !!s)};
  } catch { return {ok:false,code:'STORAGE_ERROR'}; }
}

// 잠금 대기 중 다른 문서가 저장했다면 비밀 발급 전에 중단하고, 쓰기 직전에도 다시 대조한다.
export async function sourceConflict(id: string, expected?: Source) {
  const current = await orca.storage.get(prefix + id);
  if (expected && current === null) return 'NOT_FOUND';
  if (expected ? !valid(current,id) || !same(current,expected) : current !== null) return 'CONFLICT';
}

const retiredPrefix = (id: string) => 'database.retired.v1.' + id + '.';
const retiredKey = (item: Retired) => retiredPrefix(item.sourceId) + item.credentialRef;

function matchesRecord(value: unknown, item: Retired) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string,unknown>;
  return Object.keys(record).length === 3 && record.sourceId === item.sourceId &&
    record.credentialRef === item.credentialRef && record.binding === item.binding;
}

// 프로필을 덮어쓰기 전에 구 대상의 지문만 남긴다. 이미 있던 다른 기록은 덮어쓰지 않는다.
export async function trackPrevious(source: Source) {
  if (source.driver === 'sqlite' || !source.credentialRef || !valid(source,source.id)) throw Error();
  const ref = {sourceId:source.id,credentialRef:source.credentialRef};
  const binding = await sha256(credentialBindingText(ref,restore(source).remote!,source.readOnly,source.credentialCaHash));
  const item = {...ref,binding};
  const key = retiredKey(item);
  const prior = await orca.storage.get(key);
  if (prior === null) await orca.storage.set(key,item);
  if (!(await orca.storage.keys()).includes(key) || !matchesRecord(await orca.storage.get(key),item)) throw Error();
  return item;
}

// 일반 목록은 손상 행을 건너뛰므로 폐기 판단에는 모든 원본을 다시 읽는다.
async function unused(item: Retired, expected: Map<string,Source>) {
  const keys = (await orca.storage.keys()).filter(key => key.startsWith(prefix)).sort();
  if (keys.length !== expected.size || new Set(keys).size !== keys.length) return false;
  for (const key of keys) {
    const id = key.slice(prefix.length), prior = expected.get(id);
    const row = await orca.storage.get(key);
    if (!prior || !valid(row,id) || !same(row,prior)) return false;
    if (row.driver !== 'sqlite' && (row.credentialRef?.toLowerCase() === item.credentialRef.toLowerCase() ||
        (row.credentialCaHash && (!row.tls || row.verifyCertificate === false)))) return false;
  }
  const latest = (await orca.storage.keys()).filter(key => key.startsWith(prefix)).sort();
  return keys.length === latest.length && keys.every((key,i) => key === latest[i]) &&
    !await sourceConflict(item.sourceId,expected.get(item.sourceId));
}

export async function cleanPrevious(sourceId: string, expected: Map<string,Source>, current: () => boolean, staged?: Retired) {
  const start = retiredPrefix(sourceId);
  try {
    const keys = (await orca.storage.keys()).filter(key => key.startsWith(start));
    if (new Set(keys).size !== keys.length || (staged && (!keys.includes(retiredKey(staged)) ||
        !matchesRecord(await orca.storage.get(retiredKey(staged)),staged)))) return false;
    for (const key of keys) {
      const credentialRef = key.slice(start.length);
      const value = await orca.storage.get(key);
      const binding = value && typeof value === 'object' && 'binding' in value && value.binding;
      if (!validRef(credentialRef) || typeof binding !== 'string' || !/^[a-f0-9]{64}$/.test(binding)) return false;
      const item = {sourceId,credentialRef,binding};
      if ((staged?.credentialRef === credentialRef && staged.binding !== binding) ||
          !matchesRecord(value,item) || !await unused(item,expected) ||
          !matchesRecord(await orca.storage.get(key),item) || !current()) return false;
      const result = await orca.plugin.request('database.removeUnusedCredential',item,{timeoutMs:15000});
      if (!(result?.ok === true || (result?.ok === false && result.code === 'CREDENTIAL_NOT_FOUND'))) return false;
      if (!matchesRecord(await orca.storage.get(key),item) || !current()) return false;
      await orca.storage.delete(key);
      if (await orca.storage.get(key) !== null) return false;
    }
    return true;
  } catch { return false; }
}

export async function change(id: string, expected: Source | undefined, source?: Source, revoke?: () => Promise<void>, currentRequest?: () => boolean): Promise<Result> {
  if (!uuid.test(id) || (source && !valid(source,id))) return {ok:false,code:'INVALID_SOURCE'};
  const key = prefix + id;
  const uncertain = {ok:false,code:'STORAGE_ERROR',uncertain:true} as const;
  let writing = false;
  try {
    const conflict = await sourceConflict(id,expected);
    if (conflict) return {ok:false,code:conflict};
    if (currentRequest && !currentRequest()) return {ok:false,code:'CONFLICT'};
    if (revoke) {
      await revoke();
      const latest = await orca.storage.get(key);
      if (!expected || !valid(latest,id) || !same(latest,expected)) return {ok:false,code:'CONFLICT'};
    }
    if (currentRequest && !currentRequest()) return {ok:false,code:'CONFLICT'};
    if (source) {
      writing = true;
      await orca.storage.set(key,source);
    }
    else if (expected) await orca.storage.delete(key);
    else return {ok:false,code:'NOT_FOUND'};
    // 저장소가 예외 없이 쓰기를 무시할 수도 있으므로 키와 목록 양쪽을 확인한다.
    const stored = await orca.storage.get(key);
    if (source ? !valid(stored,id) || !same(stored,source) : stored !== null) {
      if (source && !(expected && valid(stored,id) && same(stored,expected))) return uncertain;
      return {ok:false,code:'STORAGE_ERROR'};
    }
    const result = await list();
    if (!result.ok) return writing ? uncertain : result;
    const row = result.sources.find(item => item.id === id);
    if (source ? !row || !same(row,source) : !!row) return writing ? uncertain : {ok:false,code:'STORAGE_ERROR'};
    return result;
  } catch {
    // 쓰기 예외도 반영 후에 발생할 수 있다. 기존 값이 그대로인 경우에만 새 참조를 정리한다.
    if (writing) {
      try {
        const latest = await orca.storage.get(key);
        if (expected ? !valid(latest,id) || !same(latest,expected) : latest !== null) return uncertain;
      } catch { return uncertain; }
    }
    return {ok:false,code:'STORAGE_ERROR'};
  }
}
