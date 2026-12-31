import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import type { RemoteConnection, TemporaryLogin, TemporarySource } from '../protocol.ts';
import { CredentialError } from './credentials.ts';

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const valid = (id: unknown) => typeof id === 'string' && uuid.test(id);
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const ttl = 30 * 60 * 1000;

export function sourceKey(panel: string, source: TemporarySource) {
  if (!panel || !valid(source?.documentId) || !valid(source?.sourceId)) throw new CredentialError('CREDENTIAL_INVALID');
  return JSON.stringify([panel,source.documentId,source.sourceId]);
}

function binding(key: string, generation: number, r: RemoteConnection, readOnly: boolean) {
  return digest(JSON.stringify([key,generation,r.engine,r.host,r.port,r.user,r.database,
    r.tls,r.verifyCertificate,r.ca ? digest(r.ca) : null,readOnly]));
}

type Entry = {
  panel: string; generation: number; token: string; aad: string;
  iv: Buffer; encrypted: Buffer; tag: Buffer; expires: number; timer?: NodeJS.Timeout;
};

// 워커 수명에만 존재하는 키로 보호한다. 패널이 가진 핸들 원문은 보관하지 않는다.
export class TemporaryCredentials {
  private readonly secret = randomBytes(32);
  private readonly entries = new Map<string,Entry>();

  private get(key: string) {
    const entry = this.entries.get(key);
    if (entry && entry.expires <= Date.now()) this.remove(key);
    return this.entries.get(key);
  }

  remove(key: string) {
    const entry = this.entries.get(key);
    if (!entry) return;
    clearTimeout(entry.timer);
    entry.encrypted.fill(0);
    this.entries.delete(key);
  }

  inactive(key: string) {
    const entry = this.get(key);
    if (!entry) return;
    if (!entry.token) return this.remove(key);
    entry.expires = Date.now() + ttl;
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      if (this.entries.get(key) === entry) this.remove(key);
    },ttl);
    entry.timer.unref();
  }

  private decrypt(key: string, entry: Entry) {
    try {
      const cipher = createDecipheriv('aes-256-gcm',this.secret,entry.iv);
      cipher.setAAD(Buffer.from(entry.aad));
      cipher.setAuthTag(entry.tag);
      const clear = cipher.update(entry.encrypted);
      try { cipher.final(); return clear.toString('utf8'); }
      finally { clear.fill(0); }
    } catch {
      this.remove(key);
      throw new CredentialError('CREDENTIAL_STORAGE');
    }
  }

  verifyActive(key: string, handle: string, generation: number, remote: RemoteConnection, readOnly: boolean) {
    const entry = this.get(key);
    if (!entry?.token || entry.expires !== Infinity) throw new CredentialError('CREDENTIAL_NOT_FOUND');
    if (!valid(handle) || entry.token !== digest(handle) || entry.aad !== binding(key,generation,remote,readOnly)) {
      throw new CredentialError('CREDENTIAL_INVALID');
    }
  }

  // 활성 세션의 작업용 암호문은 유지하고 재인증에 쓰는 핸들만 폐기한다.
  discardHandle(key: string) {
    const entry = this.get(key);
    if (entry) entry.token = '';
  }

  active(key: string) {
    const entry = this.get(key);
    if (!entry || entry.expires !== Infinity) throw new CredentialError('CREDENTIAL_NOT_FOUND');
    return this.decrypt(key,entry);
  }

  login(key: string, login: TemporaryLogin, remote: RemoteConnection, readOnly: boolean) {
    if (login.confirmed !== true || !Number.isSafeInteger(login.generation) || login.generation < 1 ||
        (login.handle !== undefined && (!valid(login.handle) || remote.password !== ''))) {
      throw new CredentialError('CREDENTIAL_INVALID');
    }
    const entry = this.get(key);
    if (!login.handle) {
      if (entry && entry.generation > login.generation) throw new CredentialError('CREDENTIAL_INVALID');
      return remote;
    }
    if (!entry || entry.token !== digest(login.handle)) throw new CredentialError('CREDENTIAL_NOT_FOUND');
    if (entry.aad !== binding(key,login.generation,remote,readOnly)) {
      this.remove(key);
      throw new CredentialError('CREDENTIAL_INVALID');
    }
    return { ...remote, password: this.decrypt(key,entry) };
  }

  save(panel: string, key: string, login: TemporaryLogin, remote: RemoteConnection, readOnly: boolean) {
    if (login.handle && this.get(key)?.token !== digest(login.handle)) throw new CredentialError('CREDENTIAL_NOT_FOUND');
    const handle = randomUUID();
    const aad = binding(key,login.generation,remote,readOnly);
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm',this.secret,iv);
    cipher.setAAD(Buffer.from(aad));
    const encrypted = Buffer.concat([cipher.update(remote.password,'utf8'),cipher.final()]);
    const tag = cipher.getAuthTag();
    const all = [...this.entries].filter(([id]) => id !== key).sort((a,b) => a[1].expires - b[1].expires);
    const local = all.filter(([,e]) => e.panel === panel);
    const victim = local.length >= 8 ? local[0] : all.length >= 64 ? all[0] : undefined;
    if (victim?.[1].expires === Infinity) throw new CredentialError('CREDENTIAL_STORAGE');
    if (victim) this.remove(victim[0]);
    this.remove(key);
    this.entries.set(key,{panel,generation:login.generation,token:digest(handle),aad,iv,encrypted,tag,expires:Infinity});
    return handle;
  }

  clear(panel?: string, except?: string) {
    for (const [key,entry] of this.entries) if (key !== except && (panel === undefined || entry.panel === panel)) this.remove(key);
    if (panel === undefined) this.secret.fill(0);
  }
}
