import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, basename, dirname, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { queryJob } from './query-job.ts';
import { remoteJob } from './remote-job.ts';
import { sourceKey, TemporaryCredentials } from './temporary.ts';
import type { TemporaryLogin, TemporarySource, PersistCredentialInput, DiscardTemporaryHandleInput } from '../protocol.ts';
import { remoteConfig, remoteLabel } from './remote-config.ts';
import { canSavePassword, CredentialError, type Credentials } from './credentials.ts';
import { defaultReadSeconds, validReadSeconds, connectionErrorCodes, connectionErrorStages, type ConnectionErrorCode, type ConnectionErrorStage } from '../protocol.ts';
import type { ConsoleTarget, ConnectionInfo, ConnectionTestResult, CredentialReference, RemoteTestResult, QueryResult, Table, WriteTicket, RemoteConnection } from '../protocol.ts';

type Session = { info: ConnectionInfo; path: string; credentialRef?: string; remote?: RemoteConnection; readOnly: boolean; revoked?: boolean; used: number; ticket?: WriteTicket & { target?: ConsoleTarget }; job?: ChildProcess;
  scope?: string; temporaryKey?: string; documentId?: string; generation?: number;
  issuedRef?: string; persistence?: { consumed: boolean } };
export class ReadTimeoutError extends Error {}
type JobInput = { timeoutSeconds?: number; path: string; sql: string; write: boolean; schema?: boolean; remote?: RemoteConnection; action?: 'databases' | 'query' | 'schema' | 'describe'; object?: Table };

// 자식에서도 같은 허용 목록을 사용하도록 외부 참조 없이 직렬화한다.
function safeFailure(code: unknown, stage: unknown, codes: typeof connectionErrorCodes, stages: typeof connectionErrorStages) {
  const allowed = codes.find(value => value === code) ?? 'UNKNOWN';
  const phase = allowed === 'UNKNOWN' && stages.find(value => value === stage);
  return { ok: false as const, code: allowed, ...(phase ? { stage: phase } : {}) };
}

export function connectionFailure(code: unknown, stage?: unknown) {
  return safeFailure(code, stage, connectionErrorCodes, connectionErrorStages);
}

function hasOnly(value: unknown, keys: string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(key => keys.includes(key));
}

function validTables(value: unknown): value is Table[] {
  const required = ['name', 'kind', 'ddl'];
  const fields = [...required, 'key', 'schema', 'previewSql'];
  return Array.isArray(value) && value.length <= 1000 && value.every(table =>
    hasOnly(table, fields) && required.every(key => typeof table[key] === 'string') &&
    Object.values(table).every(field => typeof field === 'string'));
}

export function validConnection(value: unknown): value is ConnectionInfo {
  return hasOnly(value, ['id', 'label', 'demo', 'tables', 'temporaryHandle']) && typeof value.id === 'string' &&
    (value.temporaryHandle === undefined || typeof value.temporaryHandle === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value.temporaryHandle)) &&
    typeof value.label === 'string' && typeof value.demo === 'boolean' && validTables(value.tables);
}

export function validTest(value: unknown, remote: boolean): value is ConnectionTestResult {
  if (!remote) return hasOnly(value, ['ok']) && value.ok === true;
  return hasOnly(value, ['ok', 'databases', 'databaseListUnavailable']) && value.ok === true &&
    Array.isArray(value.databases) && value.databases.length <= 1000 &&
    value.databases.every(name => typeof name === 'string' && name.length > 0 && name.length <= 128 && !name.includes('\0')) &&
    (!('databaseListUnavailable' in value) || typeof value.databaseListUnavailable === 'boolean');
}

export function restoreMysqlTables(rows: unknown): Table[] {
  if (!Array.isArray(rows)) throw new ConnectionJobError('INVALID_RESPONSE');
  if (rows.length > 1000 || Buffer.byteLength(JSON.stringify(rows)) > 96000) throw new ConnectionJobError('SCHEMA_LIMIT');
  const quote = (name: string) => '`' + name.replaceAll('`', '``') + '`';
  const keys = new Set<string>();
  return Array.from(rows, row => {
    if (!hasOnly(row, ['schema', 'kind', 'name'])) throw new ConnectionJobError('INVALID_RESPONSE');
    const { schema, kind, name } = row;
    if (typeof schema !== 'string' || !schema || schema.includes('\0') ||
        typeof name !== 'string' || !name || name.includes('\0') ||
        typeof kind !== 'string' || !['table', 'view', 'procedure', 'function'].includes(kind)) {
      throw new ConnectionJobError('INVALID_RESPONSE');
    }
    // 스키마 길이로 경계를 구분해 이름에 구분자가 있어도 기존 키를 유지한다.
    const key = `${kind}:${schema.length}:${schema}${name}`;
    if (keys.has(key)) throw new ConnectionJobError('INVALID_RESPONSE');
    keys.add(key);
    const table: Table = { key, schema, name, kind, ddl: '' };
    if (kind === 'table' || kind === 'view') table.previewSql = `SELECT * FROM ${quote(schema)}.${quote(name)} LIMIT 500;`;
    return table;
  });
}

export class ConnectionJobError extends Error {
  readonly code: ConnectionErrorCode;
  readonly stage?: ConnectionErrorStage;
  constructor(code: unknown, testing = false, stage?: unknown) {
    super(testing ? '연결 테스트에 실패했습니다.' : '원격 DB 연결에 실패했습니다.');
    const failure = connectionFailure(code, stage);
    this.code = failure.code;
    this.stage = failure.stage;
  }
}

export function executeJob<T>(input: JobInput, signal?: AbortSignal, started?: (worker: ChildProcess) => void, timeoutMs = !input.write && input.action === 'query' ? (input.timeoutSeconds ?? defaultReadSeconds) * 1000 : 10000): Promise<T> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(Error('작업이 취소되었습니다.')); return; }
    const connecting = input.action === 'databases' || input.action === 'schema';
    const failure = connecting
      ? `(${safeFailure.toString()})(error?.code,error?.stage,${JSON.stringify(connectionErrorCodes)},${JSON.stringify(connectionErrorStages)})`
      : '{ok:false,error:error.message,code:error.code==="AUTH_DENIED"?"AUTH_DENIED":undefined}';
    const script = input.remote
      ? `(${remoteJob.toString()})(JSON.parse(require('node:fs').readFileSync(0,'utf8'))).then(value=>process.stdout.write(JSON.stringify({ok:true,value})),error=>process.stdout.write(JSON.stringify(${failure})))`
      : `(${queryJob.toString()})()`;
    // Windows용 Orca의 AOT 호스트는 -e를 지원하지 않아 같은 설치의 Electron을 Node 모드로 실행한다.
    const executable = process.platform === 'win32' && isAbsolute(process.execPath) &&
      /[\\/]resources[\\/]runtime[\\/]bun-aot[\\/]orca-runtime\.exe$/i.test(process.execPath)
      ? resolvePath(dirname(process.execPath), '../../..', 'Orca.exe')
      : process.execPath;
    const worker = spawn(executable, ['--max-old-space-size=128', '-e', script], {
      shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      cwd: resolvePath(dirname(fileURLToPath(import.meta.url)), '../..'),
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
    });
    started?.(worker);
    let finished = false;
    const finish = (error?: Error, value?: T) => {
      if (finished) return;
      finished = true; clearTimeout(timer); signal?.removeEventListener('abort', cancel);
      if (worker.exitCode === null) worker.kill();
      if (error) reject(error); else resolve(value!);
    };
    const warning = input.write ? ' 쓰기 결과는 다시 조회해 확인하세요.' : '';
    const cancel = () => finish(Error('작업이 취소되었습니다.' + warning));
    const timer = setTimeout(() => {
      if (connecting) finish(new ConnectionJobError('TIMEOUT'));
      else if (input.action === 'query' && !input.write) finish(new ReadTimeoutError('조회 제한 시간 ' + timeoutMs / 1000 + '초를 초과했습니다.'));
      else finish(Error('실행 제한 시간 10초를 초과했습니다.' + warning));
    }, timeoutMs);
    signal?.addEventListener('abort', cancel, { once: true });
    let output = '';
    let outputBytes = 0;
    worker.stdout.setEncoding('utf8');
    worker.stdout.on('data', chunk => {
      outputBytes += Buffer.byteLength(chunk);
      if (outputBytes > 220000) finish(connecting ? new ConnectionJobError('INVALID_RESPONSE') : Error('응답 크기 제한을 초과했습니다.'));
      else output += chunk;
    });
    worker.stderr.resume();
    const processError = (error: Error) => finish(connecting ? new ConnectionJobError('UNKNOWN', false, 'CHILD_PROCESS') : error);
    worker.stdin.on('error', processError);
    worker.stdin.end(JSON.stringify(input));
    worker.once('error', processError);
    worker.once('close', code => {
      if (code !== 0) { finish(connecting ? new ConnectionJobError('CHILD_EXIT') : Error('작업이 중단되었습니다.' + warning)); return; }
      try {
        const message = JSON.parse(output);
        if (connecting && (typeof message?.ok !== 'boolean' || (message.ok && !hasOnly(message, ['ok', 'value'])))) {
          finish(new ConnectionJobError('INVALID_RESPONSE'));
        } else if (message.ok && input.action === 'schema' && (input.remote?.engine === 'mysql' || input.remote?.engine === 'mariadb')) {
          finish(undefined, restoreMysqlTables(message.value) as T);
        } else if (message.ok) finish(undefined, message.value);
        else finish((connecting || message.code === 'AUTH_DENIED') && input.remote ? new ConnectionJobError(message.code, false, message.stage) : Error(message.error));
      }
      catch (error) {
        if (error instanceof ConnectionJobError) finish(error);
        else finish(connecting ? new ConnectionJobError('INVALID_RESPONSE') : Error('DB 실행 결과를 읽지 못했습니다.'));
      }
    });
  });
}

function sqlInput(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 100000 || value.includes('\0')) throw Error('1~100,000자의 SQL을 입력해 주세요.');
  return value;
}

export class DatabaseService {
  private sessions = new Map<string, Session>();
  inUse() { return !!(this.sessions.size || this.connecting.size || this.inFlight.size); }
  // 취소·전환으로 패널에서 사라져도 실제 작업이 끝날 때까지 삭제를 막는다.
  private inFlight = new Set<{ credentialRef?: string; issuedRef?: string }>();
  private connecting = new Map<string, { controller: AbortController; testing: boolean; credentialRef?: string; scope?: string }>();
  private readonly vault = new TemporaryCredentials();
  private readonly credentials?: Credentials;

  constructor(credentials?: Credentials) { this.credentials = credentials; }

  private persistenceTarget(panel: string, input: PersistCredentialInput, signal: AbortSignal) {
    const key = sourceKey(panel,input);
    const session = this.sessions.get(panel);
    if (!session || !this.isCurrent(panel,session.info.id) || signal.aborted) throw new CredentialError('CREDENTIAL_NOT_FOUND');
    if (!session.remote || session.temporaryKey !== key || session.generation !== input.generation ||
        session.info.id !== input.connectionId) throw new CredentialError('CREDENTIAL_INVALID');
    this.vault.verifyActive(key,input.handle,input.generation,session.remote,session.readOnly);
    if (!session.persistence || !this.credentials) throw new CredentialError('CREDENTIAL_INVALID');
    return { session, key, remote:session.remote, grant:session.persistence, credentials:this.credentials };
  }

  async persistCredential(panel: string, input: PersistCredentialInput, signal: AbortSignal) {
    const { session, key, remote, grant, credentials } = this.persistenceTarget(panel,input,signal);
    if (grant.consumed) throw new CredentialError('CREDENTIAL_INVALID');
    grant.consumed = true;
    const sourceId = input.sourceId;
    const result = await credentials.save({ sourceId, remote:{ ...remote, password:this.vault.active(key) }, readOnly:session.readOnly });
    if (!result.ok) return result;
    try {
      if (this.persistenceTarget(panel,input,signal).grant !== grant) throw new CredentialError('CREDENTIAL_INVALID');
    } catch (error) {
      // 아직 패널에 전달되지 않은 신규 참조만 정리한다.
      const cleanup = await credentials.remove({ sourceId, credentialRef:result.credentialRef });
      if (!cleanup.ok) throw new CredentialError('CREDENTIAL_STORAGE');
      throw error;
    }
    session.issuedRef = result.credentialRef;
    return result;
  }

  async discardTemporaryHandle(panel: string, input: DiscardTemporaryHandleInput, signal: AbortSignal) {
    const { session, key, remote, grant, credentials } = this.persistenceTarget(panel,input,signal);
    if (!session.issuedRef || session.issuedRef !== input.credentialRef) throw new CredentialError('CREDENTIAL_INVALID');
    await credentials.resolve(input,remote,session.readOnly);
    if (this.persistenceTarget(panel,input,signal).grant !== grant) throw new CredentialError('CREDENTIAL_INVALID');
    this.vault.discardHandle(key);
    session.credentialRef = session.issuedRef;
    session.issuedRef = undefined;
    session.persistence = undefined;
    return { ok:true as const };
  }

  private revoke(panel: string, session: Session) {
    if (session.temporaryKey) this.vault.remove(session.temporaryKey);
    session.revoked = true;
    session.ticket = undefined;
    if (!session.job) this.sessions.delete(panel);
  }

  forgetTemporary(panel: string, source: TemporarySource) {
    const key = sourceKey(panel,source);
    const pending = this.connecting.get(panel);
    if (pending?.scope === key) {
      pending.controller.abort();
      this.connecting.delete(panel);
    }
    this.dropSource(panel,key);
    return null;
  }

  private dropSource(panel: string, key: string) {
    const current = this.sessions.get(panel);
    if (current?.scope === key) this.revoke(panel,current);
    this.vault.remove(key);
  }

  isCurrent(panel: string, id: string) {
    const current = this.sessions.get(panel);
    if (!current || current.info.id !== id || current.revoked || current.job || this.connecting.has(panel)) return false;
    if (current.temporaryKey && Date.now() - current.used >= 1800000) {
      this.revoke(panel,current);
      return false;
    }
    return true;
  }

  // 승인이나 저장 권한이 취소돼도 이미 발급한 참조는 세션이 남아 있는 동안 보호한다.
  usesCredential(ref: string) {
    for (const session of this.sessions.values()) {
      if (session.credentialRef === ref || session.issuedRef === ref) return true;
    }
    for (const pending of this.inFlight) if (pending.credentialRef === ref || pending.issuedRef === ref) return true;
    return false;
  }

  revokeCredential(credentialRef: string) {
    for (const pending of this.connecting.values()) {
      if (pending.credentialRef === credentialRef) pending.controller.abort();
    }
    for (const [panel, session] of this.sessions) {
      if (session.credentialRef !== credentialRef) continue;
      this.revoke(panel,session);
    }
  }

  private session(panel: string, id: string): Session {
    const session = this.sessions.get(panel);
    if (!session || session.revoked || session.info.id !== id) throw Error('연결이 변경되었습니다. 다시 연결해 주세요.');
    if (session.job || this.connecting.has(panel)) throw Error('이 패널에서 실행 중인 작업을 먼저 완료하거나 취소해 주세요.');
    if (!this.isCurrent(panel,id)) throw Error('연결이 만료되었습니다.');
    session.used = Date.now();
    return session;
  }

  async connect(panel: string, path: unknown, signal?: AbortSignal, remoteInput?: unknown, readOnly: unknown = true, ref?: CredentialReference, login?: TemporaryLogin, source: TemporarySource | undefined = login): Promise<ConnectionInfo> {
    const session = this.sessions.get(panel);
    if (session) { session.ticket = undefined; session.persistence = undefined; }
    const scope = source === undefined ? undefined : sourceKey(panel,source);
    if ((login !== undefined && (sourceKey(panel,login) !== scope || ref || !remoteInput || path !== '' || typeof readOnly !== 'boolean')) ||
        (ref && (!source || source.sourceId !== ref.sourceId))) throw new CredentialError('CREDENTIAL_INVALID');
    if (session) {
      const different = scope && session.scope && session.scope !== scope && session.documentId === source?.documentId;
      const next = remoteInput as Partial<RemoteConnection> | undefined;
      const tlsChanged = session.remote && typeof next?.tls === 'boolean' &&
        (next.verifyCertificate === undefined || typeof next.verifyCertificate === 'boolean') &&
        (session.remote.tls !== next.tls || session.remote.verifyCertificate !== (next.verifyCertificate ?? true));
      // 다른 소스의 후보 정책은 원본에 적용하지 않는다.
      if (source && session.documentId && session.documentId !== source.documentId && login?.handle) throw new CredentialError('CREDENTIAL_NOT_FOUND');
      if (!different && !login?.handle && (session.readOnly !== readOnly || tlsChanged)) this.revoke(panel,session);
    }
    this.connecting.get(panel)?.controller.abort();
    this.connecting.delete(panel);
    return this.open(panel, path, signal, remoteInput, false, readOnly, ref, login, source);
  }

  async testConnection(panel: string, path: unknown, signal?: AbortSignal, remoteInput?: unknown, readOnly: unknown = true, ref?: CredentialReference): Promise<ConnectionTestResult> {
    return this.open(panel, path, signal, remoteInput, true, readOnly, ref);
  }

  protected loadDatabases(remote: RemoteConnection, signal: AbortSignal) {
    return executeJob<RemoteTestResult>({ path: '', sql: '', write: false, remote, action: 'databases' }, signal);
  }

  protected loadTables(path: string, remote: RemoteConnection | undefined, signal: AbortSignal) {
    return executeJob<Table[]>({ path, sql: '', write: false, schema: true, remote, action: 'schema' }, signal);
  }

  private open(panel: string, path: unknown, signal: AbortSignal | undefined, remoteInput: unknown, testing: false, readOnly: unknown, ref?: CredentialReference, login?: TemporaryLogin, source?: TemporarySource): Promise<ConnectionInfo>;
  private open(panel: string, path: unknown, signal: AbortSignal | undefined, remoteInput: unknown, testing: true, readOnly: unknown, ref?: CredentialReference): Promise<ConnectionTestResult>;
  private async open(panel: string, path: unknown, signal: AbortSignal | undefined, remoteInput: unknown, testing: boolean, readOnly: unknown, ref?: CredentialReference, login?: TemporaryLogin, source?: TemporarySource): Promise<ConnectionInfo | ConnectionTestResult> {
    const scope = source && sourceKey(panel,source);
    let remoteJobStarted = false;
    const controller = new AbortController();
    const request = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal;
    const pending = { controller, testing, credentialRef: ref?.credentialRef, scope };
    try {
      if (this.sessions.get(panel)?.job || (testing && this.connecting.has(panel))) throw Error('연결 또는 쿼리가 진행 중입니다.');
      if (ref && (!this.credentials || path !== '' || !remoteInput || typeof readOnly !== 'boolean')) throw new CredentialError('CREDENTIAL_INVALID');
      if (typeof readOnly !== 'boolean') throw Error('읽기 전용 설정을 확인해 주세요.');
      if (typeof path !== 'string' || path.length > 4096 || path.includes('\0')) throw Error('올바른 SQLite 파일 경로를 입력해 주세요.');
      let remote: RemoteConnection | undefined;
      try { remote = remoteInput === undefined ? undefined : remoteConfig(remoteInput); }
      catch (error) {
        if (ref || login) throw new CredentialError('CREDENTIAL_INVALID');
        throw error;
      }
      if (!testing) {
        for (const [id, session] of this.sessions) if (!session.job && Date.now() - session.used >= 1800000) this.revoke(id,session);
        const current = this.sessions.get(panel);
        if (scope && current?.scope === scope && !login?.handle) {
          const before = current.remote && { ...current.remote, password: '' };
          const after = remote && { ...remote, password: '' };
          if (JSON.stringify(before) !== JSON.stringify(after) || current.generation !== login?.generation ||
              current.credentialRef !== ref?.credentialRef || (!remote && path.trim() !== current.path)) this.revoke(panel,current);
        }
      }
      if (!this.sessions.has(panel) && this.sessions.size + this.connecting.size >= 16) throw Error('동시 연결 패널은 최대 16개입니다.');
      this.connecting.set(panel, pending);
      if (ref) this.inFlight.add(pending);
      request.throwIfAborted();
      // 핸들 재인증으로 암호를 복호화하기 전에 최초 입력 여부를 판정한다.
      const direct = login && login.handle === undefined && remote && canSavePassword(remote.password);
      if (login && scope && remote) {
        try { remote = this.vault.login(scope,login,remote,readOnly); }
        catch (error) {
          if (login.handle && error instanceof CredentialError && error.code !== 'CREDENTIAL_NOT_FOUND') this.dropSource(panel,scope);
          throw error;
        }
      }
      if (ref && this.credentials && remote) {
        remote = await this.credentials.resolve(ref, remote, readOnly);
        request.throwIfAborted();
      }
      remoteJobStarted = !!remote;
      if (testing && remote) {
        const result = await this.loadDatabases(remote, request);
        request.throwIfAborted();
        if (!validTest(result, true)) throw new ConnectionJobError('INVALID_RESPONSE');
        return result;
      }
      let resolved = '';
      if (!remote && path.trim()) {
        if (!isAbsolute(path.trim())) throw Error('SQLite 파일의 절대 경로를 입력해 주세요.');
        resolved = await realpath(path.trim());
        if (!(await stat(resolved)).isFile()) throw Error('일반 SQLite 파일을 선택해 주세요.');
      }
      const tables = await this.loadTables(resolved, remote, request);
      request.throwIfAborted();
      if (!validTables(tables)) throw new ConnectionJobError('INVALID_RESPONSE');
      if (testing) return { ok: true };
      const info = { id: randomUUID(), label: remote ? remoteLabel(remote) : resolved ? basename(resolved) : '샘플 데이터 · 메모리', demo: !remote && !resolved, tables };
      // 마지막 대기 이후 취소와 소유권을 확인하고 추가 대기 없이 교체한다.
      if (this.connecting.get(panel)?.controller !== controller) throw Error('연결이 취소되었습니다.');
      const previous = this.sessions.get(panel);
      const temporaryHandle = login && scope && remote ? this.vault.save(panel,scope,login,remote,readOnly) : undefined;
      if (previous?.temporaryKey && previous.scope !== scope) this.vault.inactive(previous.temporaryKey);
      if (scope && !temporaryHandle) this.vault.remove(scope);
      if (previous?.documentId && previous.documentId !== source?.documentId) {
        this.vault.clear(panel,scope);
      }
      this.sessions.set(panel, { info, path: resolved, remote: temporaryHandle && remote ? {...remote,password:''} : remote,
        persistence: direct ? { consumed:false } : undefined,
        scope, documentId: source?.documentId, generation: login?.generation, temporaryKey: temporaryHandle ? scope : undefined,
        credentialRef: ref?.credentialRef, readOnly: info.demo || readOnly, used: Date.now() });
      return temporaryHandle ? { ...info, temporaryHandle } : info;
    } catch (error) {
      if (request.aborted) throw Error('연결이 취소되었습니다.');
      if (scope && error instanceof ConnectionJobError && error.code === 'AUTH_DENIED') this.dropSource(panel,scope);
      if (error instanceof CredentialError) throw error;
      if (error instanceof ConnectionJobError) throw new ConnectionJobError(error.code, testing, error.stage);
      if (remoteJobStarted) throw new ConnectionJobError('UNKNOWN', testing);
      if (testing) throw Error('연결 테스트에 실패했습니다.');
      throw error;
    } finally {
      this.inFlight.delete(pending);
      if (this.connecting.get(panel)?.controller === controller) this.connecting.delete(panel);
    }
  }

  private target(panel:string, session:Session, target?:ConsoleTarget) {
    if (target === undefined) return;
    const remote = session.remote;
    if (!target || !remote || remote.engine === 'postgres' || !session.documentId ||
        session.scope !== sourceKey(panel,{documentId:session.documentId,sourceId:target.sourceId}) ||
        typeof target.database !== 'string' || !target.database || target.database.includes('\0') ||
        (remote.database ? remote.database !== target.database :
          !session.info.tables.some(table => table.schema === target.database))) {
      throw Error('콘솔의 데이터 소스와 DB를 확인하고 다시 연결하세요.');
    }
    return target.database;
  }

  async query(panel: string, id: string, sql: unknown, signal?: AbortSignal, timeoutSeconds = defaultReadSeconds, target?:ConsoleTarget): Promise<QueryResult> {
    if (!validReadSeconds(timeoutSeconds)) throw Error('조회 제한 시간이 올바르지 않습니다.');
    const session = this.session(panel, id);
    const statement = sqlInput(sql);
    session.ticket = undefined;
    return this.run(session, statement, false, signal, timeoutSeconds,this.target(panel,session,target));
  }

  prepareWrite(panel: string, id: string, sql: unknown, target?:ConsoleTarget): WriteTicket {
    const session = this.session(panel, id);
    if (session.readOnly) throw Error('읽기 전용 연결입니다.');
    session.ticket = undefined;
    const database = this.target(panel,session,target);
    const ticket = { token: randomUUID(), sql: sqlInput(sql), label: session.remote ? remoteLabel(database ? {...session.remote,database} : session.remote) : session.path, expiresAt: Date.now() + 60000 };
    session.ticket = target ? { ...ticket,target:{...target} } : ticket;
    return ticket;
  }

  async commitWrite(panel: string, token: unknown, signal?: AbortSignal): Promise<QueryResult> {
    const session = this.sessions.get(panel);
    if (session?.readOnly) throw Error('읽기 전용 연결입니다.');
    const ticket = session?.ticket;
    if (!session || !ticket || token !== ticket.token || ticket.expiresAt < Date.now()) throw Error('변경 확인이 만료되었거나 유효하지 않습니다.');
    this.session(panel, session.info.id);
    session.ticket = undefined;
    return this.run(session, ticket.sql, true, signal,undefined,this.target(panel,session,ticket.target));
  }

  private async execute<T>(session: Session, input: JobInput, signal?: AbortSignal, database?:string): Promise<T> {
    this.inFlight.add(session);
    try {
      const remote = session.remote && session.temporaryKey
        ? { ...session.remote, password: this.vault.active(session.temporaryKey) } : session.remote;
      const value = await executeJob<T>({ ...input, remote:database && remote ? {...remote,database} : remote }, signal, worker => { session.job = worker; });
      if (session.revoked) throw Error(input.write ? '연결이 변경되었습니다. 쓰기 결과는 다시 확인하세요.' : '연결이 변경되었습니다.');
      // 장시간 조회 중인 시간은 유휴 시간에 포함하지 않는다.
      session.used = Date.now();
      return value;
    } catch (error) {
      if (error instanceof CredentialError || (error instanceof ConnectionJobError && error.code === 'AUTH_DENIED')) {
        if (session.temporaryKey) this.vault.remove(session.temporaryKey);
        session.revoked = true;
        session.ticket = undefined;
      }
      throw error;
    }
    finally { this.inFlight.delete(session); session.job = undefined; }
  }

  private run(session: Session, sql: string, write: boolean, signal?: AbortSignal, timeoutSeconds?: number, database?:string): Promise<QueryResult> {
    return this.execute(session,{ path: session.path, action: 'query', sql, write, timeoutSeconds },signal,database);
  }

  async refresh(panel: string, id: string, signal?: AbortSignal): Promise<ConnectionInfo> {
    const session = this.session(panel, id);
    session.ticket = undefined;
    const tables = await this.execute<Table[]>(session,{ path: session.path, action: 'schema', sql: '', write: false, schema: true },signal);
    session.info = { ...session.info, tables }; return session.info;
  }

  async describe(panel: string, id: string, key: string, signal?: AbortSignal): Promise<string> {
    const session = this.session(panel, id);
    const object = session.info.tables.find(table => (table.key ?? table.name) === key);
    if (!object) throw Error('객체가 없거나 연결이 변경되었습니다. 새로고침하세요.');
    if (!session.remote) return object.ddl;
    return this.execute(session,{ path: '', action: 'describe', object, sql: '', write: false },signal);
  }

  discardApproval(panel: string) {
    const session = this.sessions.get(panel);
    if (session) session.ticket = undefined;
  }

  cancel(panel: string): null {
    this.discardApproval(panel);
    const session = this.sessions.get(panel);
    if (session) session.persistence = undefined;
    const pending = this.connecting.get(panel);
    pending?.controller.abort();
    if (pending?.testing) return null;
    this.connecting.delete(panel);
    this.sessions.get(panel)?.job?.kill();
    return null;
  }

  disconnect(panel: string): null {
    this.cancel(panel); this.connecting.delete(panel); this.sessions.delete(panel); this.vault.clear(panel); return null;
  }

  dispose() {
    for (const { controller } of this.connecting.values()) controller.abort();
    for (const panel of this.sessions.keys()) this.cancel(panel);
    this.sessions.clear();
    this.vault.clear();
  }
}
