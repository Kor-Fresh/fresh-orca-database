import type { RemoteConnection } from '../protocol.ts';

export type Profile = { id: string; name: string; path: string; readonly readOnly: boolean; remote?: Omit<RemoteConnection, 'password'> };
export type Source = Pick<Profile, 'id' | 'name' | 'readOnly'> & (
  { driver: 'sqlite'; path: string } |
  { driver: RemoteConnection['engine']; host: string; port: number; user: string; database?: string; tls: boolean; verifyCertificate?: boolean; credentialRef?: string; credentialCaHash?: string }
);
type Result = { ok: true; sources: Source[] } | { ok: false; code: 'INVALID_SOURCE' | 'NOT_FOUND' | 'STORAGE_ERROR' | 'CONFLICT' };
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
  const hash = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(ca));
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

// 같은 항목이 다른 패널에서 바뀌었다면 오래된 폼으로 덮어쓰지 않는다.
export async function change(id: string, expected: Source | undefined, source?: Source, revoke?: () => Promise<void>): Promise<Result> {
  if (!uuid.test(id) || (source && !valid(source,id))) return {ok:false,code:'INVALID_SOURCE'};
  try {
    const key = prefix + id;
    const current = await orca.storage.get(key);
    if (expected && current === null) return {ok:false,code:'NOT_FOUND'};
    if (expected ? !valid(current,id) || !same(current,expected) : current !== null) return {ok:false,code:'CONFLICT'};
    if (revoke) {
      await revoke();
      const latest = await orca.storage.get(key);
      if (!expected || !valid(latest,id) || !same(latest,expected)) return {ok:false,code:'CONFLICT'};
    }
    if (source) await orca.storage.set(key,source);
    else if (expected) await orca.storage.delete(key);
    else return {ok:false,code:'NOT_FOUND'};
    // 저장소가 예외 없이 쓰기를 무시할 수도 있으므로 키와 목록 양쪽을 확인한다.
    const stored = await orca.storage.get(key);
    if (source ? !valid(stored,id) || !same(stored,source) : stored !== null) return {ok:false,code:'STORAGE_ERROR'};
    const result = await list();
    if (!result.ok) return result;
    const row = result.sources.find(item => item.id === id);
    if (source ? !row || !same(row,source) : !!row) return {ok:false,code:'STORAGE_ERROR'};
    return result;
  } catch { return {ok:false,code:'STORAGE_ERROR'}; }
}
