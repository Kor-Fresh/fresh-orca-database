export function queryJob() {
  const { readFileSync, statSync } = require('node:fs') as typeof import('node:fs');
  const workerData = JSON.parse(readFileSync(0, 'utf8'));
  const post = (message: unknown) => process.stdout.write(JSON.stringify(message));
  let database: import('node:sqlite').DatabaseSync | undefined;
  try {
    const { DatabaseSync } = require('node:sqlite') as typeof import('node:sqlite');
    const { path, sql, write, schema } = workerData as { path: string; sql: string; write: boolean; schema?: boolean };
    const started = Date.now();
    if (path && !statSync(path).isFile()) throw Error('기존 SQLite 파일만 연결할 수 있습니다.');
    database = new DatabaseSync(path || ':memory:', { readOnly: !!path && !write, enableForeignKeyConstraints: true });
    database.exec('PRAGMA busy_timeout=3000');
    if (!path) {
      database.exec("CREATE TABLE products(id INTEGER PRIMARY KEY, name TEXT, category TEXT, price REAL, stock INTEGER); INSERT INTO products VALUES(1,'Notebook','Office',12.5,48),(2,'Desk lamp','Home',39,16),(3,'Travel mug','Lifestyle',24.5,32),(4,'Keyboard','Electronics',89,12); CREATE TABLE orders(id INTEGER PRIMARY KEY, product_id INTEGER REFERENCES products(id), quantity INTEGER); INSERT INTO orders VALUES(1,2,3),(2,4,1)");
    }
    if (!write) database.exec('PRAGMA query_only=ON');
    if (schema) {
      const tables = database.prepare("SELECT name, type AS kind, coalesce(sql,'') AS ddl FROM sqlite_schema WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name LIMIT 501").all();
      if (tables.length > 500 || Buffer.byteLength(JSON.stringify(tables)) > 96000) throw Error('스키마가 너무 큽니다. 최대 500개 테이블과 96KB 스키마를 지원합니다.');
      post({ ok: true, value: tables });
    } else {
      const trimmed = sql.replace(/\/\*[\s\S]*?\*\/|--[^\r\n]*/g, ' ').trimStart();
      if (/^(BEGIN|COMMIT|END|ROLLBACK|SAVEPOINT|RELEASE|ATTACH|DETACH|VACUUM|PRAGMA)\b/i.test(trimmed)) {
        throw Error('트랜잭션 제어·ATTACH·VACUUM·PRAGMA는 이 버전에서 지원하지 않습니다.');
      }
      const statement = database.prepare(sql);
      const tail = sql.slice(statement.sourceSQL.length).replace(/\/\*[\s\S]*?\*\/|--[^\r\n]*/g, '').trim();
      if (tail) throw Error('SQL은 한 문장씩 실행해 주세요. 실행되지 않았습니다.');
      statement.setReadBigInts(true);
      const columns = statement.columns().map(column => column.name);
      if (new Set(columns).size !== columns.length) throw Error('중복 열 이름에 AS 별칭을 지정해 주세요.');
      if (columns.length > 100 || Buffer.byteLength(JSON.stringify(columns)) > 8000) throw Error('최대 100개의 열을 조회할 수 있습니다.');
      const rows: (string | null)[][] = [];
      let truncated = false;
      let changed = 0;
      let bytes = 0;
      if (!columns.length) {
        changed = Number(statement.run().changes);
      } else {
        for (const row of statement.iterate()) {
          const values = columns.map(column => {
            const value = row[column];
            if (value === null) return null;
            if (value instanceof Uint8Array) return `[BLOB ${value.byteLength} bytes]`;
            const text = String(value);
            if (text.length > 4000) { truncated = true; return text.slice(0, 4000) + '… [잘림]'; }
            return text;
          });
          const size = Buffer.byteLength(JSON.stringify(values));
          if (rows.length === 500 || bytes + size > 96000) { truncated = true; break; }
          rows.push(values); bytes += size;
        }
        if (write) changed = Number(database.prepare('SELECT changes() AS count').get()!.count);
      }
      post({ ok: true, value: { columns, rows, elapsedMs: Date.now() - started, truncated, changed, readOnly: !write } });
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : '데이터베이스 실행 오류';
    post({ ok: false, error: message.includes('node:sqlite') ? 'Orca Worker에 Node.js 22.16 이상 및 node:sqlite 지원이 필요합니다.' : message });
  } finally {
    database?.close();
  }
}
