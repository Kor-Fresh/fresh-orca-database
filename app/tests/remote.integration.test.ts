import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseService } from '../src/utils/database.ts';

for (const engine of ['postgres', 'mysql', 'mariadb'] as const) {
  const configuration = process.env[`ORCA_TEST_${engine.toUpperCase()}`];
  test(`${engine} 실제 테스트 서버 연결·객체 조회·SQL 실행`, { skip: !configuration }, async () => {
    const service = new DatabaseService();
    try {
      const info = await service.connect('integration', '', undefined, { ...JSON.parse(configuration!), engine });
      assert.equal(info.demo, false);
      const result = await service.query('integration', info.id, 'SELECT 1 AS value');
      assert.equal(result.rows[0][0], '1');
      const refreshed = await service.refresh('integration', info.id);
      for (const kind of ['table', 'view', 'procedure', 'function']) {
        const object = refreshed.tables.find(item => item.kind === kind);
        assert.ok(object, `테스트 DB에 ${kind} fixture가 필요합니다.`);
        assert.ok(await service.describe('integration', info.id, object.key!));
      }
    } finally { service.dispose(); }
  });
}
