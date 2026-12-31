import type { OrcaWorkerApi, PanelRequestContext } from 'orca/worker';
import type { PluginRequestInput, PluginRequestOutput, PluginRequests } from 'orca/host';
import { gitServices, gitUpdater } from './utils/git-update.ts';
import type { ConnectionFailure, ConnectionInput, CredentialReference, CredentialFailure } from './protocol.ts';
import { CredentialError, Credentials } from './utils/credentials.ts';
import { connectionFailure, ConnectionJobError, DatabaseService, validConnection, validTest } from './utils/database.ts';

import { readJobs } from './utils/read-jobs.ts';

let service: DatabaseService | undefined;
let stopReads: (() => void) | undefined;

function onConnectionError(error: unknown): ConnectionFailure {
  if (error instanceof CredentialError) return { ok: false, code: error.code };
  if (error instanceof ConnectionJobError) return connectionFailure(error.code, error.stage);
  throw error;
}

function reference(input: ConnectionInput): CredentialReference | undefined {
  if (input?.sourceId === undefined && input?.credentialRef === undefined) return undefined;
  return { sourceId: input?.sourceId ?? '', credentialRef: input?.credentialRef ?? '' };
}

export default function activate(orca: OrcaWorkerApi) {
  const credentials = new Credentials(orca.secrets);
  const database = new DatabaseService(credentials);
  service = database;
  const reads = readJobs(database);
  let tasks = 0;
  const updates = gitUpdater(orca.storage,()=>tasks>0 || database.inUse(),gitServices());
  stopReads = () => { updates.dispose(); reads.dispose(); };
  orca.panels.handle('database.gitUpdate',(input,context)=>updates.request(input?.action,context.signal));
  function handle<K extends keyof PluginRequests>(name:K,fn:(input:PluginRequestInput<K>,context:PanelRequestContext)=>
    PluginRequestOutput<K>|Promise<PluginRequestOutput<K>>) {
    orca.panels.handle<K>(name,async(input,context)=>{
      if (updates.locked()) throw Error('업데이트 진행 중입니다.');
      tasks++;
      try { return await fn(input,context); } finally { tasks--; }
    });
  }
  // 같은 소스에서 다른 패널의 저장·삭제가 진행 중이면 지연 실행하지 않고 거부한다.
  const writing = new Set<string>();
  const invalid = { ok:false, code:'CREDENTIAL_INVALID' } as const;
  async function exclusive<T>(id: string, action: () => Promise<T>): Promise<T | CredentialFailure> {
    if (typeof id !== 'string' || writing.has(id)) return { ok:false, code:'CREDENTIAL_INVALID' };
    writing.add(id);
    try { return await action(); }
    catch (error) { return { ok:false, code:error instanceof CredentialError ? error.code : 'CREDENTIAL_STORAGE' }; }
    finally { writing.delete(id); }
  }
  handle('database.persistCredential', (input, context) =>
    exclusive(input?.sourceId, () => database.persistCredential(context.panel.id,input,context.signal)));
  handle('database.discardTemporaryHandle', (input, context) =>
    exclusive(input?.sourceId, () => database.discardTemporaryHandle(context.panel.id,input,context.signal)));
  handle('database.saveCredential', input => exclusive(input?.sourceId, () => credentials.save(input)));
  // 워커 간 배타성을 보장할 수 없어 저장소를 조회하거나 삭제하지 않고 정리 기록을 유지한다.
  handle('database.removeUnusedCredential', () => ({ ok:false as const, code:'CREDENTIAL_STORAGE' as const }));
  handle('database.removeCredential', input => exclusive(input?.sourceId, async () => {
    const result = await credentials.remove(input);
    if (result.ok) database.revokeCredential(input.credentialRef);
    return result;
  }));
  handle('database.connect', (input, context) => {
    const panel = context.panel.id;
    const ref = reference(input);
    // 공개 연결은 문서와 소스에 귀속한다. 미저장 암호는 한시 인증 경로로만 받는다.
    if (input?.temporary === undefined && ((!input?.remote && !input?.source) ||
        (!ref && input?.remote?.password))) {
      database.discardApproval(panel);
      return { ok: false as const, code: 'CREDENTIAL_INVALID' as const };
    }
    return database.connect(panel, input?.path, context.signal, input?.remote, input?.readOnly, ref, input?.temporary, input?.source)
      .then(info => validConnection(info) ? info : connectionFailure('INVALID_RESPONSE'), onConnectionError);
  });
  handle('database.testConnection', (input, context) =>
    input?.temporary !== undefined ? invalid :
    database.testConnection(context.panel.id, input?.path, context.signal, input?.remote, input?.readOnly, reference(input))
      .then(result => validTest(result, input?.remote !== undefined) ? result : connectionFailure('INVALID_RESPONSE'), onConnectionError));
  handle('database.refresh', (input, context) => database.refresh(context.panel.id, input?.connectionId, context.signal));
  handle('database.describe', (input, context) => database.describe(context.panel.id, input?.connectionId, input?.key, context.signal));
  handle('database.isCurrent', (input, context) => database.isCurrent(context.panel.id, input?.connectionId));
  handle('database.forgetTemporary', (input, context) => database.forgetTemporary(context.panel.id, input));
  handle('database.disconnect', (_input, context) => { reads.cancel(context.panel.id); return database.disconnect(context.panel.id); });
  handle('database.query', (input, context) => reads.request(context.panel.id,input,context.signal));
  handle('database.prepareWrite', (input, context) => database.prepareWrite(context.panel.id, input?.connectionId, input?.sql,input?.target));
  handle('database.commitWrite', (input, context) => database.commitWrite(context.panel.id, input?.token, context.signal));
  handle('database.cancel', (_input, context) => { reads.cancel(context.panel.id); return database.cancel(context.panel.id); });
}

export function deactivate() { stopReads?.(); stopReads = undefined; service?.dispose(); service = undefined; }
