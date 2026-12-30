import { createHash, randomUUID } from 'node:crypto';
import type { OrcaWorkerApi } from 'orca/worker';
import type { CredentialErrorCode, CredentialFailure, CredentialReference, RemoteConnection, SaveCredentialInput } from '../protocol.ts';
import { remoteConfig } from './remote-config.ts';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const validId = (value: unknown): value is string => typeof value === 'string' && uuid.test(value);
const key = (ref: string) => 'database.credential.v1.' + ref;
const invalid = { ok: false, code: 'CREDENTIAL_INVALID' } as const;
const unavailable = { ok: false, code: 'CREDENTIAL_STORAGE' } as const;
const missing = { ok: false, code: 'CREDENTIAL_NOT_FOUND' } as const;

export class CredentialError extends Error {
  readonly code: CredentialErrorCode;
  constructor(code: CredentialErrorCode) {
    super('저장한 인증 정보를 사용할 수 없습니다.');
    this.code = code;
  }
}

// 원격 설정을 그대로 저장하지 않고 정규화된 접속 대상과 보안 옵션을 함께 묶는다.
function binding(ref: CredentialReference, remote: RemoteConnection, readOnly: boolean) {
  const { engine, host, port, user, database, tls, verifyCertificate, ca } = remote;
  return createHash('sha256').update(JSON.stringify([
    ref.sourceId, ref.credentialRef, engine, host, port, user, database, tls, verifyCertificate,
    ca ? createHash('sha256').update(ca, 'utf8').digest('hex') : null, readOnly
  ])).digest('hex');
}

export class Credentials {
  private readonly secrets: OrcaWorkerApi['secrets'];

  constructor(secrets: OrcaWorkerApi['secrets']) {
    this.secrets = secrets;
  }

  async save(input: SaveCredentialInput): Promise<{ ok: true; credentialRef: string } | CredentialFailure> {
    if (!validId(input?.sourceId) || typeof input.readOnly !== 'boolean') return invalid;
    let remote: RemoteConnection;
    try { remote = remoteConfig(input.remote); } catch { return invalid; }
    if (!remote.password) return invalid;
    const sourceId = input.sourceId;
    const credentialRef = randomUUID();
    const value = JSON.stringify({ sourceId, binding: binding({ sourceId, credentialRef }, remote, input.readOnly), password: remote.password });
    try {
      await this.secrets.set(key(credentialRef), value);
      if (await this.secrets.get(key(credentialRef)) === value) return { ok: true, credentialRef };
    } catch { /* 저장 결과가 불명확할 때도 새 참조만 정리한다. */ }
    try { await this.secrets.delete(key(credentialRef)); } catch { /* 저장소 오류만 전달한다. */ }
    return unavailable;
  }

  async remove(ref: CredentialReference): Promise<{ ok: true } | CredentialFailure> {
    if (!validId(ref?.sourceId) || !validId(ref.credentialRef)) return invalid;
    const id = key(ref.credentialRef);
    try {
      const value = await this.secrets.get(id);
      if (value === null) return missing;
      if (JSON.parse(value)?.sourceId !== ref.sourceId) return invalid;
      await this.secrets.delete(id);
      if (await this.secrets.get(id) !== null) return unavailable;
      return { ok: true };
    } catch { return unavailable; }
  }

  async resolve(ref: CredentialReference, remote: RemoteConnection, readOnly: boolean): Promise<RemoteConnection> {
    if (!validId(ref.sourceId) || !validId(ref.credentialRef) || remote.password !== '') throw new CredentialError(invalid.code);
    try {
      const value = await this.secrets.get(key(ref.credentialRef));
      if (value === null) throw new CredentialError(missing.code);
      const saved = JSON.parse(value);
      if (saved?.sourceId !== ref.sourceId || saved.binding !== binding(ref, remote, readOnly)) throw new CredentialError(invalid.code);
      if (typeof saved.password !== 'string' || !saved.password) throw new CredentialError(unavailable.code);
      return remoteConfig({ ...remote, password: saved.password });
    } catch (error) {
      if (error instanceof CredentialError) throw error;
      throw new CredentialError(unavailable.code);
    }
  }
}
