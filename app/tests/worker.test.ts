import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import type { OrcaWorkerApi, PanelRequestContext } from 'orca/worker';
import activate, { deactivate } from '../src/worker.ts';

test('공식 패널 요청 핸들러가 호출자 패널 ID를 사용', async () => {
  const handlers = new Map<string, (input: unknown, context: PanelRequestContext) => unknown>();
  const api = { panels: { handle(name: string, handler: (input: unknown, context: PanelRequestContext) => unknown) { handlers.set(name, handler); return { dispose() {} }; } } } as unknown as OrcaWorkerApi;
  activate(api);
  try {
    assert.equal(handlers.size, 17);
    assert.equal(typeof handlers.get('database.discardTemporaryHandle'), 'function');
    assert.deepEqual([...handlers.keys()].filter(name => /credential/i.test(name)).sort(),
      ['database.persistCredential', 'database.removeCredential', 'database.removeUnusedCredential', 'database.saveCredential']);
    assert.equal(typeof handlers.get('database.testConnection'), 'function');
    const context: PanelRequestContext = { panel: { id: 'test', surface: 'panel', contributionId: 'database' }, signal: new AbortController().signal };
    const source = { documentId: randomUUID(), sourceId: randomUUID() };
    const connection = await handlers.get('database.connect')!({ path: '', source }, context) as { id: string };
    const result = await handlers.get('database.query')!({ connectionId: connection.id, sql: 'SELECT 42 AS answer' }, context) as { rows: string[][] };
    assert.equal(result.rows[0][0], '42');
    await assert.rejects(Promise.resolve().then(() => handlers.get('database.query')!({ connectionId: connection.id, sql: 'SELECT 1' }, { ...context, panel: { ...context.panel, id: 'other' } })));
  } finally { deactivate(); }
});
