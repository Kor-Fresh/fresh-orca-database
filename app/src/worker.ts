import type { OrcaWorkerApi } from 'orca/worker';
import type { ConnectionFailure, ConnectionInput, CredentialReference } from './protocol.ts';
import { CredentialError, Credentials } from './utils/credentials.ts';
import { connectionFailure, ConnectionJobError, DatabaseService, validConnection, validTest } from './utils/database.ts';

let service: DatabaseService | undefined;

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
  orca.panels.handle('database.saveCredential', input => credentials.save(input));
  orca.panels.handle('database.removeCredential', async input => {
    const result = await credentials.remove(input);
    if (result.ok) database.revokeCredential(input.credentialRef);
    return result;
  });
  orca.panels.handle('database.connect', (input, context) =>
    database.connect(context.panel.id, input?.path, context.signal, input?.remote, input?.readOnly, reference(input))
      .then(info => validConnection(info) ? info : connectionFailure('INVALID_RESPONSE'), onConnectionError));
  orca.panels.handle('database.testConnection', (input, context) =>
    database.testConnection(context.panel.id, input?.path, context.signal, input?.remote, input?.readOnly, reference(input))
      .then(result => validTest(result, input?.remote !== undefined) ? result : connectionFailure('INVALID_RESPONSE'), onConnectionError));
  orca.panels.handle('database.refresh', (input, context) => database.refresh(context.panel.id, input?.connectionId, context.signal));
  orca.panels.handle('database.describe', (input, context) => database.describe(context.panel.id, input?.connectionId, input?.key, context.signal));
  orca.panels.handle('database.disconnect', (_input, context) => database.disconnect(context.panel.id));
  orca.panels.handle('database.query', (input, context) => database.query(context.panel.id, input?.connectionId, input?.sql, context.signal));
  orca.panels.handle('database.prepareWrite', (input, context) => database.prepareWrite(context.panel.id, input?.connectionId, input?.sql));
  orca.panels.handle('database.commitWrite', (input, context) => database.commitWrite(context.panel.id, input?.token, context.signal));
  orca.panels.handle('database.cancel', (_input, context) => database.cancel(context.panel.id));
}

export function deactivate() { service?.dispose(); service = undefined; }
