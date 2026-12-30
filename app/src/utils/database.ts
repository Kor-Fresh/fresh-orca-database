import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, basename, dirname, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { queryJob } from './query-job.ts';
import { remoteJob } from './remote-job.ts';
import { remoteConfig, remoteLabel } from './remote-config.ts';
import { CredentialError, type Credentials } from './credentials.ts';
import { connectionErrorCodes, connectionErrorStages, type ConnectionErrorCode, type ConnectionErrorStage } from '../protocol.ts';
import type { ConnectionInfo, ConnectionTestResult, CredentialReference, RemoteTestResult, QueryResult, Table, WriteTicket, RemoteConnection } from '../protocol.ts';

type Session = { info: ConnectionInfo; path: string; credentialRef?: string; remote?: RemoteConnection; readOnly: boolean; revoked?: boolean; used: number; ticket?: WriteTicket; job?: ChildProcess };
type JobInput = { path: string; sql: string; write: boolean; schema?: boolean; remote?: RemoteConnection; action?: 'databases' | 'query' | 'schema' | 'describe'; object?: Table };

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
  return hasOnly(value, ['id', 'label', 'demo', 'tables']) && typeof value.id === 'string' &&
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

export function executeJob<T>(input: JobInput, signal?: AbortSignal, started?: (worker: ChildProcess) => void, timeoutMs = 10000): Promise<T> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(Error('작업이 취소되었습니다.')); return; }
    const connecting = input.action === 'databases' || input.action === 'schema';
    const failure = connecting
      ? `(${safeFailure.toString()})(error?.code,error?.stage,${JSON.stringify(connectionErrorCodes)},${JSON.stringify(connectionErrorStages)})`
      : '{ok:false,error:error.message}';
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
    const cancel = () => finish(Error('작업이 취소되었습니다. 쓰기 작업이었다면 다시 실행하기 전에 결과를 조회해 확인하세요.'));
    const timer = setTimeout(() => finish(connecting ? new ConnectionJobError('TIMEOUT') : Error('실행 제한 시간 10초를 초과했습니다. 쓰기 작업은 결과를 조회해 확인하세요.')), timeoutMs);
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
      if (code !== 0) { finish(connecting ? new ConnectionJobError('CHILD_EXIT') : Error('작업이 중단되었습니다. 쓰기 작업은 결과를 조회해 확인하세요.')); return; }
      try {
        const message = JSON.parse(output);
        if (connecting && (typeof message?.ok !== 'boolean' || (message.ok && !hasOnly(message, ['ok', 'value'])))) {
          finish(new ConnectionJobError('INVALID_RESPONSE'));
        } else if (message.ok && input.action === 'schema' && (input.remote?.engine === 'mysql' || input.remote?.engine === 'mariadb')) {
          finish(undefined, restoreMysqlTables(message.value) as T);
        } else if (message.ok) finish(undefined, message.value);
        else finish(connecting && input.remote ? new ConnectionJobError(message.code, false, message.stage) : Error(message.error));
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
  private connecting = new Map<string, { controller: AbortController; testing: boolean; credentialRef?: string }>();
  private readonly credentials?: Credentials;

  constructor(credentials?: Credentials) { this.credentials = credentials; }

  revokeCredential(credentialRef: string) {
    for (const pending of this.connecting.values()) {
      if (pending.credentialRef === credentialRef) pending.controller.abort();
    }
    for (const [panel, session] of this.sessions) {
      if (session.credentialRef !== credentialRef) continue;
      session.ticket = undefined;
      if (session.job) session.revoked = true;
      else this.sessions.delete(panel);
    }
  }

  private session(panel: string, id: string): Session {
    const session = this.sessions.get(panel);
    if (!session || session.revoked || session.info.id !== id) throw Error('연결이 변경되었습니다. 다시 연결해 주세요.');
    if (session.job || this.connecting.has(panel)) throw Error('이 패널에서 실행 중인 작업을 먼저 완료하거나 취소해 주세요.');
    session.used = Date.now();
    return session;
  }

  async connect(panel: string, path: unknown, signal?: AbortSignal, remoteInput?: unknown, readOnly: unknown = true, ref?: CredentialReference): Promise<ConnectionInfo> {
    const session = this.sessions.get(panel);
    if (session) {
      session.ticket = undefined;
      const next = remoteInput as Partial<RemoteConnection> | undefined;
      const tlsChanged = session.remote && typeof next?.tls === 'boolean' &&
        (next.verifyCertificate === undefined || typeof next.verifyCertificate === 'boolean') &&
        (session.remote.tls !== next.tls || session.remote.verifyCertificate !== (next.verifyCertificate ?? true));
      if (session.readOnly !== readOnly || tlsChanged) {
        // 진행 중인 작업의 취소 핸들은 보존하고 이전 연결의 재사용을 막는다.
        if (session.job) session.revoked = true;
        else this.sessions.delete(panel);
      }
    }
    this.connecting.get(panel)?.controller.abort();
    this.connecting.delete(panel);
    return this.open(panel, path, signal, remoteInput, false, readOnly, ref);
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

  private open(panel: string, path: unknown, signal: AbortSignal | undefined, remoteInput: unknown, testing: false, readOnly: unknown, ref?: CredentialReference): Promise<ConnectionInfo>;
  private open(panel: string, path: unknown, signal: AbortSignal | undefined, remoteInput: unknown, testing: true, readOnly: unknown, ref?: CredentialReference): Promise<ConnectionTestResult>;
  private async open(panel: string, path: unknown, signal: AbortSignal | undefined, remoteInput: unknown, testing: boolean, readOnly: unknown, ref?: CredentialReference): Promise<ConnectionInfo | ConnectionTestResult> {
    let remoteJobStarted = false;
    const controller = new AbortController();
    const request = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal;
    try {
      if (this.sessions.get(panel)?.job || (testing && this.connecting.has(panel))) throw Error('연결 또는 쿼리가 진행 중입니다.');
      if (ref && (!this.credentials || path !== '' || !remoteInput || typeof readOnly !== 'boolean')) throw new CredentialError('CREDENTIAL_INVALID');
      if (typeof readOnly !== 'boolean') throw Error('읽기 전용 설정을 확인해 주세요.');
      if (typeof path !== 'string' || path.length > 4096 || path.includes('\0')) throw Error('올바른 SQLite 파일 경로를 입력해 주세요.');
      let remote: RemoteConnection | undefined;
      try { remote = remoteInput === undefined ? undefined : remoteConfig(remoteInput); }
      catch (error) {
        if (ref) throw new CredentialError('CREDENTIAL_INVALID');
        throw error;
      }
      if (!testing) {
        for (const [id, session] of this.sessions) if (!session.job && Date.now() - session.used > 1800000) this.sessions.delete(id);
      }
      if (!this.sessions.has(panel) && this.sessions.size + this.connecting.size >= 16) throw Error('동시 연결 패널은 최대 16개입니다.');
      this.connecting.set(panel, { controller, testing, credentialRef: ref?.credentialRef });
      request.throwIfAborted();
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
      this.sessions.set(panel, { info, path: resolved, remote, credentialRef: ref?.credentialRef, readOnly: info.demo || readOnly, used: Date.now() });
      return info;
    } catch (error) {
      if (request.aborted) throw Error('연결이 취소되었습니다.');
      if (error instanceof CredentialError) throw error;
      if (error instanceof ConnectionJobError) throw new ConnectionJobError(error.code, testing, error.stage);
      if (remoteJobStarted) throw new ConnectionJobError('UNKNOWN', testing);
      if (testing) throw Error('연결 테스트에 실패했습니다.');
      throw error;
    } finally {
      if (this.connecting.get(panel)?.controller === controller) this.connecting.delete(panel);
    }
  }

  async query(panel: string, id: string, sql: unknown, signal?: AbortSignal): Promise<QueryResult> {
    const session = this.session(panel, id);
    const statement = sqlInput(sql);
    session.ticket = undefined;
    return this.run(session, statement, false, signal);
  }

  prepareWrite(panel: string, id: string, sql: unknown): WriteTicket {
    const session = this.session(panel, id);
    if (session.readOnly) throw Error('읽기 전용 연결입니다.');
    const ticket = { token: randomUUID(), sql: sqlInput(sql), label: session.remote ? remoteLabel(session.remote) : session.path, expiresAt: Date.now() + 60000 };
    session.ticket = ticket;
    return ticket;
  }

  async commitWrite(panel: string, token: unknown, signal?: AbortSignal): Promise<QueryResult> {
    const session = this.sessions.get(panel);
    if (session?.readOnly) throw Error('읽기 전용 연결입니다.');
    const ticket = session?.ticket;
    if (!session || !ticket || token !== ticket.token || ticket.expiresAt < Date.now()) throw Error('변경 확인이 만료되었거나 유효하지 않습니다.');
    this.session(panel, session.info.id);
    session.ticket = undefined;
    return this.run(session, ticket.sql, true, signal);
  }

  private async run(session: Session, sql: string, write: boolean, signal?: AbortSignal): Promise<QueryResult> {
    try { return await executeJob<QueryResult>({ path: session.path, remote: session.remote, action: 'query', sql, write }, signal, worker => { session.job = worker; }); }
    finally { session.job = undefined; }
  }

  async refresh(panel: string, id: string, signal?: AbortSignal): Promise<ConnectionInfo> {
    const session = this.session(panel, id);
    session.ticket = undefined;
    try {
      const tables = await executeJob<Table[]>({ path: session.path, remote: session.remote, action: 'schema', sql: '', write: false, schema: true }, signal, worker => { session.job = worker; });
      session.info = { ...session.info, tables }; return session.info;
    } finally { session.job = undefined; }
  }

  async describe(panel: string, id: string, key: string, signal?: AbortSignal): Promise<string> {
    const session = this.session(panel, id);
    const object = session.info.tables.find(table => (table.key ?? table.name) === key);
    if (!object) throw Error('객체가 없거나 연결이 변경되었습니다. 새로고침하세요.');
    if (!session.remote) return object.ddl;
    try {
      return await executeJob<string>({ path: '', remote: session.remote, action: 'describe', object, sql: '', write: false }, signal, worker => { session.job = worker; });
    } finally { session.job = undefined; }
  }

  cancel(panel: string): null {
    const pending = this.connecting.get(panel);
    pending?.controller.abort();
    if (pending?.testing) return null;
    const session = this.sessions.get(panel);
    if (session) { session.ticket = undefined; session.job?.kill(); }
    return null;
  }

  disconnect(panel: string): null {
    this.cancel(panel); this.connecting.delete(panel); this.sessions.delete(panel); return null;
  }

  dispose() {
    for (const { controller } of this.connecting.values()) controller.abort();
    for (const panel of this.sessions.keys()) this.cancel(panel);
    this.sessions.clear();
  }
}
