export const defaultReadSeconds = 300;
export const maxReadSeconds = 3600;
export function validReadSeconds(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= maxReadSeconds;
}
export type ConsoleTarget = { sourceId: string; database: string };
export type Statement = { connectionId: string; sql: string; target?: ConsoleTarget };
export type ReadRequest = (Statement & { timeoutSeconds?: number }) | { connectionId: string; readId: string };
export type ReadReply = QueryResult | { readId: string } | { timedOut: true };

export type RemoteConnection = { engine: 'postgres' | 'mysql' | 'mariadb'; host: string; port: number; database?: string; user: string; password: string; tls: boolean; verifyCertificate?: boolean; ca?: string };
export type RemoteTestResult = { ok: true; databases: string[]; databaseListUnavailable?: boolean };
export const connectionErrorCodes = ['DRIVER_LOAD', 'DNS', 'NETWORK', 'TIMEOUT', 'TLS', 'AUTH_DENIED', 'DB_PERMISSION', 'DB_NOT_FOUND', 'CONNECTION_LIMIT', 'HOST_BLOCKED', 'HOST_NOT_ALLOWED', 'CHILD_EXIT', 'SCHEMA_LIMIT', 'SCHEMA_QUERY', 'INVALID_RESPONSE', 'UNKNOWN'] as const;
export const connectionErrorStages = ['DRIVER_LOAD', 'CONNECT', 'SCHEMA', 'CHILD_PROCESS'] as const;
export type ConnectionErrorStage = typeof connectionErrorStages[number];
export type ConnectionErrorCode = typeof connectionErrorCodes[number];
export type CredentialErrorCode = 'CREDENTIAL_INVALID' | 'CREDENTIAL_NOT_FOUND' | 'CREDENTIAL_STORAGE';
export type CredentialFailure = { ok: false; code: CredentialErrorCode };
export type CredentialReference = { sourceId: string; credentialRef: string };
export type RemoveUnusedCredentialInput = CredentialReference & { binding: string };

// 기존 보안 저장소와 같은 순서로 직렬화한다. 해시는 각 실행 환경에서 UTF-8로 계산한다.
export function credentialBindingText(ref: CredentialReference, remote: Omit<RemoteConnection,'password'|'ca'>,
  readOnly: boolean, credentialCaHash?: string): string {
  const verify = remote.verifyCertificate ?? true;
  if (credentialCaHash !== undefined && (!remote.tls || !verify || typeof credentialCaHash !== 'string' ||
      !/^[a-f0-9]{64}$/.test(credentialCaHash))) throw Error('인증서 지문을 확인할 수 없습니다.');
  return JSON.stringify([ref.sourceId, ref.credentialRef, remote.engine, remote.host.trim(), remote.port,
    remote.user, remote.database || null, remote.tls, verify, credentialCaHash ?? null, readOnly]);
}
export type SaveCredentialInput = { sourceId: string; remote: RemoteConnection; readOnly: boolean };
export type ConnectionFailure = { ok: false; code: ConnectionErrorCode | CredentialErrorCode; stage?: ConnectionErrorStage };
export type ConnectionTestResult = RemoteTestResult | { ok: true; databases?: never; databaseListUnavailable?: never };
export type TemporarySource = { documentId: string; sourceId: string };
export type PersistCredentialInput = TemporarySource & { connectionId: string; generation: number; handle: string };
export type DiscardTemporaryHandleInput = PersistCredentialInput & { credentialRef: string };
export type TemporaryLogin = TemporarySource & { generation: number; confirmed: true; handle?: string };
export type ConnectionInput = { path: string; remote?: RemoteConnection; readOnly?: boolean; temporary?: TemporaryLogin; source?: TemporarySource } & Partial<CredentialReference>;
export type Table = { name: string; kind: string; ddl: string; key?: string; schema?: string; previewSql?: string };
export type ConnectionInfo = { id: string; label: string; demo: boolean; tables: Table[]; temporaryHandle?: string };
export type QueryResult = {
  columns: string[]; rows: (string | null)[][]; elapsedMs: number;
  truncated: boolean; changed: number; readOnly: boolean;
  additionalResults?: QueryResult[];
};
export type WriteTicket = { token: string; sql: string; label: string; expiresAt: number };

export const autoGitKey = 'database.gitAuto.v1';
export const gitAttemptKey = 'database.gitAttempt.v1';
export type GitAction = 'read'|'auto'|'install'|'enable'|'disable';
export type GitState = { enabled:boolean; status:'ready'|'off'|'busy'|'blocked'|'current'|'approval'|'unknown'|'failed'|'loaded'|'submitted'; version?:string };

declare module 'orca' {
  interface PluginRequests {
    'database.gitUpdate': {input:{action:GitAction}; output:GitState};
    'database.isCurrent': { input: { connectionId: string }; output: boolean };
    'database.forgetTemporary': { input: TemporarySource; output: null };
    'database.persistCredential': { input: PersistCredentialInput; output: { ok: true; credentialRef: string } | CredentialFailure };
    'database.discardTemporaryHandle': { input: DiscardTemporaryHandleInput; output: { ok: true } | CredentialFailure };
    'database.saveCredential': { input: SaveCredentialInput; output: { ok: true; credentialRef: string } | CredentialFailure };
    'database.removeCredential': { input: CredentialReference; output: { ok: true } | CredentialFailure };
    'database.removeUnusedCredential': { input: RemoveUnusedCredentialInput; output: { ok: true } | CredentialFailure };
    'database.connect': { input: ConnectionInput; output: ConnectionInfo | ConnectionFailure };
    'database.testConnection': { input: ConnectionInput; output: ConnectionTestResult | ConnectionFailure };
    'database.refresh': { input: { connectionId: string }; output: ConnectionInfo };
    'database.describe': { input: { connectionId: string; key: string }; output: string };
    'database.disconnect': { output: null };
    'database.query': { input: ReadRequest; output: ReadReply };
    'database.prepareWrite': { input: Statement; output: WriteTicket };
    'database.commitWrite': { input: { token: string }; output: QueryResult };
    'database.cancel': { output: null };
  }
}
