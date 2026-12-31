import type { ConnectionErrorCode, RemoteConnection, RemoteTestResult, QueryResult, Table } from '../protocol.ts';

export type RemoteJobInput = { timeoutSeconds?: number; remote: RemoteConnection; action: 'databases' | 'schema' | 'describe' | 'query'; sql: string; write: boolean; object?: Table };

type MysqlSchemaRow = { schema: string; kind: string; name: string };

export async function remoteJob(input: RemoteJobInput, loadDriver: (name: string) => any = require): Promise<RemoteTestResult | (Table | MysqlSchemaRow)[] | QueryResult | string> {
  const { remote, action, write } = input;
  const started = Date.now();
  const readMs = action === 'query' && !write ? (input.timeoutSeconds ?? 300) * 1000 : undefined;
  const postgres = remote.engine === 'postgres';
  const identifier = (name: string) => postgres ? '"' + name.replaceAll('"', '""') + '"' : '`' + name.replaceAll('`', '``') + '`';
  const qualified = (object: Table) => identifier(object.schema!) + '.' + identifier(object.name);
  const verify = remote.verifyCertificate !== false;
  const ssl = remote.tls ? { rejectUnauthorized: verify, ...(!postgres ? { verifyIdentity: verify } : {}), ...(verify && remote.ca ? { ca: remote.ca } : {}) } : undefined;
  let database: any;
  // 자식 프로세스는 이 함수만 직렬화하므로 분류기도 함수 안에 둔다.
  let stage: 'driver' | 'connect' | 'metadata' = 'driver';
  const schemaLimit = Error('스키마 크기 제한을 초과했습니다.');
  const invalidSchema = Error('스키마 응답 형식이 잘못되었습니다.');
  const classify = (error: unknown): ConnectionErrorCode => {
    if (error === schemaLimit) return 'SCHEMA_LIMIT';
    if (error === invalidSchema) return 'INVALID_RESPONSE';
    if (stage === 'driver') return 'DRIVER_LOAD';
    if (!error || typeof error !== 'object') return 'UNKNOWN';
    const { code, errno } = error as { code?: unknown; errno?: unknown };
    if (code === 'ETIMEDOUT' || code === 'ESOCKETTIMEDOUT') return 'TIMEOUT';
    if (code === 'ECONNREFUSED' || code === 'ECONNRESET' || code === 'EHOSTUNREACH' || code === 'ENETUNREACH' || code === 'EPIPE' || code === 'PROTOCOL_CONNECTION_LOST') return 'NETWORK';
    if (postgres ? code === '42501' : code === 'ER_DBACCESS_DENIED_ERROR' || code === 'ER_TABLEACCESS_DENIED_ERROR' || errno === 1044 || errno === 1142) return 'DB_PERMISSION';
    if (stage === 'metadata' && action === 'schema') {
      if (postgres && (code === '42601' || code === '42P21')) return 'SCHEMA_QUERY';
      if (!postgres && ((typeof errno === 'number' && [1064, 1267, 1270, 1271].includes(errno)) ||
        (typeof code === 'string' && ['ER_PARSE_ERROR', 'ER_CANT_AGGREGATE_2COLLATIONS', 'ER_CANT_AGGREGATE_3COLLATIONS', 'ER_CANT_AGGREGATE_NCOLLATIONS'].includes(code)))) return 'SCHEMA_QUERY';
    }
    if (stage !== 'connect') return 'UNKNOWN';
    if (!postgres) {
      if (code === 'ER_CON_COUNT_ERROR' || errno === 1040) return 'CONNECTION_LIMIT';
      if (code === 'ER_HOST_IS_BLOCKED' || errno === 1129) return 'HOST_BLOCKED';
      if (code === 'ER_HOST_NOT_PRIVILEGED' || errno === 1130) return 'HOST_NOT_ALLOWED';
    }
    if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'DNS';
    if (typeof code === 'string' && ['HANDSHAKE_NO_SSL_SUPPORT', 'HANDSHAKE_SSL_ERROR', 'ERR_TLS_CERT_ALTNAME_INVALID', 'CERT_HAS_EXPIRED', 'CERT_NOT_YET_VALID', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'UNABLE_TO_GET_ISSUER_CERT', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'ERR_SSL_WRONG_VERSION_NUMBER'].includes(code)) return 'TLS';
    if (postgres ? code === '28P01' || code === '28000' : code === 'ER_ACCESS_DENIED_ERROR' || errno === 1045) return 'AUTH_DENIED';
    if (postgres ? code === '3D000' : code === 'ER_BAD_DB_ERROR' || errno === 1049) return 'DB_NOT_FOUND';
    return 'UNKNOWN';
  };
  let pg: any;
  const request = async (sql: string, values: unknown[] = []): Promise<any[]> => {
    if (postgres) return (await database.query({ text: sql, values, queryMode: 'extended' })).rows;
    return (await database.promise().execute(sql, values))[0];
  };
  try {
    if (postgres) {
      pg = loadDriver('pg');
      stage = 'connect';
      database = new pg.Client({ host: remote.host, port: remote.port, database: remote.database || 'postgres', user: remote.user, password: remote.password, ssl: ssl ?? false, connectionTimeoutMillis: 5000, statement_timeout: readMs ?? 9000, application_name: 'orca-database' });
      database.on('error', () => {});
      await database.connect();
    } else {
      const mysql = loadDriver('mysql2');
      stage = 'connect';
      database = mysql.createConnection({ host: remote.host, port: remote.port, ...(remote.database ? { database: remote.database } : {}), user: remote.user, password: remote.password, ssl, connectTimeout: 5000, multipleStatements: false, flags: '-LOCAL_FILES', supportBigNumbers: true, bigNumberStrings: true, dateStrings: true });
      database.on('error', () => {});
      await new Promise<void>((resolve, reject) => database.connect((error: Error | null) => error ? reject(error) : resolve()));
    }
    stage = 'metadata';
    if (action === 'databases') {
      try {
        const rows = await request(postgres
          ? "SELECT datname AS name FROM pg_database WHERE datallowconn AND NOT datistemplate AND has_database_privilege(oid, 'CONNECT') ORDER BY datname LIMIT 1001"
          : 'SELECT SCHEMA_NAME AS name FROM information_schema.SCHEMATA ORDER BY SCHEMA_NAME LIMIT 1001');
        const databases = rows.map(row => row.name);
        if (databases.length > 1000 || databases.some(name => typeof name !== 'string' || !name || name.length > 128 || name.includes('\0')) || Buffer.byteLength(JSON.stringify(databases)) > 96000) {
          return { ok: true, databases: [], databaseListUnavailable: true };
        }
        return { ok: true, databases };
      } catch {
        return { ok: true, databases: [], databaseListUnavailable: true };
      }
    }
    if (action === 'schema') {
      if (!postgres && !remote.database) return [];
      const records = postgres
        ? await request("SELECT c.oid::text AS key, n.nspname AS schema, c.relname AS name, CASE WHEN c.relkind IN ('v','m') THEN 'view' ELSE 'table' END AS kind FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.relkind IN ('r','p','v','m') AND n.nspname NOT LIKE 'pg_%' AND n.nspname <> 'information_schema' UNION ALL SELECT p.oid::text, n.nspname, p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')', CASE WHEN p.prokind='p' THEN 'procedure' ELSE 'function' END FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE p.prokind IN ('p','f') AND n.nspname NOT LIKE 'pg_%' AND n.nspname <> 'information_schema' ORDER BY schema, kind, name LIMIT 1001")
        : await request("SELECT TABLE_SCHEMA AS `schema`, TABLE_NAME AS name, CASE WHEN TABLE_TYPE='VIEW' THEN 'view' ELSE 'table' END AS kind FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() UNION ALL SELECT ROUTINE_SCHEMA, ROUTINE_NAME, LOWER(ROUTINE_TYPE) FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA=DATABASE() ORDER BY `schema`, kind, name LIMIT 1001");
      if (!Array.isArray(records)) throw invalidSchema;
      if (records.length > 1000) throw schemaLimit;
      const objects = records.map(record => {
        if (!record || typeof record.schema !== 'string' || !record.schema || typeof record.name !== 'string' || !record.name ||
          !['table', 'view', 'function', 'procedure'].includes(record.kind) ||
          (postgres && (typeof record.key !== 'string' || !record.key))) throw invalidSchema;
        const { schema, name, kind } = record;
        // MySQL 계열은 원본 세 필드만 전송하고 워커에서 파생 필드를 복원한다.
        if (!postgres) {
          if (schema.includes('\0') || name.includes('\0')) throw invalidSchema;
          return { schema, kind, name };
        }
        const object: Table = { key: `${kind}:${record.key}`, schema, name, kind, ddl: '' };
        if (object.kind === 'table' || object.kind === 'view') object.previewSql = `SELECT * FROM ${qualified(object)} LIMIT 500;`;
        return object;
      });
      if (Buffer.byteLength(JSON.stringify(objects)) > 96000) throw schemaLimit;
      return objects;
    }
    if (action === 'describe') {
      const object = input.object!;
      let definition: string;
      if (postgres) {
        const oid = object.key!.split(':')[1];
        if (object.kind === 'procedure' || object.kind === 'function') {
          definition = String((await request('SELECT pg_get_functiondef($1::oid) AS definition', [oid]))[0]?.definition ?? '정의를 조회할 권한이 없습니다.');
        } else if (object.kind === 'view') {
          definition = String((await request('SELECT pg_get_viewdef($1::oid, true) AS definition', [oid]))[0]?.definition ?? '정의를 조회할 권한이 없습니다.');
        } else {
          const columns = await request('SELECT a.attname AS name, format_type(a.atttypid,a.atttypmod) AS type, a.attnotnull AS required, pg_get_expr(d.adbin,d.adrelid) AS default_value FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum WHERE a.attrelid=$1::oid AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum', [oid]);
          const constraints = await request('SELECT conname AS name, pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid=$1::oid', [oid]);
          const indexes = await request('SELECT pg_get_indexdef(indexrelid) AS definition FROM pg_index WHERE indrelid=$1::oid', [oid]);
          definition = `열·제약·인덱스 정보 (복원용 전체 DDL 아님)\n${qualified(object)}\n` + JSON.stringify({ columns, constraints, indexes }, null, 2);
        }
      } else {
        const kind = { table: 'TABLE', view: 'VIEW', procedure: 'PROCEDURE', function: 'FUNCTION' }[object.kind];
        if (!kind) throw Error('지원하지 않는 객체입니다.');
        const records = await request(`SHOW CREATE ${kind} ${qualified(object)}`);
        const record = records[0] ?? {};
        const key = Object.keys(record).find(name => /^Create /i.test(name));
        definition = key && record[key] ? String(record[key]) : '정의를 조회할 권한이 없거나 객체가 없습니다.';
      }
      if (definition.length > 24000) return definition.slice(0, 24000) + '\n[정의가 잘렸습니다]';
      return definition;
    }
    const leading = input.sql.replace(/\/\*[\s\S]*?\*\/|--[^\r\n]*|#[^\r\n]*/g, ' ').trimStart();
    if (!write && !/^(SELECT|WITH|SHOW|DESCRIBE|DESC|EXPLAIN)\b/i.test(leading)) throw Error('이 SQL은 변경 허용과 실행 확인이 필요합니다.');
    if (/^(BEGIN|START|COMMIT|END|ROLLBACK|SAVEPOINT|RELEASE|SET|USE|DELIMITER|COPY)\b/i.test(leading)) throw Error('명시적 트랜잭션·세션 제어와 COPY는 지원하지 않습니다. SQL 한 문장씩 실행하세요.');
    if (!write) await request(postgres ? 'BEGIN READ ONLY' : 'START TRANSACTION READ ONLY');
    const sets: QueryResult[] = [];
    let totalBytes = 0;
    let totalRows = 0;
    let headerBytes = 0;
    const resultSet = (index: number, names?: string[]) => {
      if (index >= 16) throw Error('결과 집합은 최대 16개입니다.');
      if (!sets[index]) sets[index] = { columns: [], rows: [], elapsedMs: 0, truncated: false, changed: 0, readOnly: !write };
      const set = sets[index];
      if (names && !set.columns.length) {
        headerBytes += Buffer.byteLength(JSON.stringify(names));
        if (names.length > 100 || headerBytes > 8000) throw Error('열 또는 헤더 크기 제한을 초과했습니다.');
        set.columns = names;
      }
      return set;
    };
    const accept = (values: unknown[], index: number) => {
      const set = resultSet(index);
      const row = values.map(value => {
        if (value == null) return null;
        if (Buffer.isBuffer(value)) return `[BLOB ${value.length} bytes]`;
        const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
        if (text.length > 4000) { set.truncated = true; return text.slice(0, 4000) + '… [잘림]'; }
        return text;
      });
      const size = Buffer.byteLength(JSON.stringify(row));
      if (totalRows >= 500 || totalBytes + size > 96000) { set.truncated = true; return; }
      set.rows.push(row); totalRows++; totalBytes += size;
    };
    await new Promise<void>((resolve, reject) => {
      if (postgres) {
        const query = new pg.Query({ text: input.sql, rowMode: 'array', queryMode: 'extended' });
        query.on('row', (row: unknown[], metadata: { fields: { name: string }[] }) => {
          try { resultSet(0, metadata.fields.map(field => field.name)); accept(row, 0); } catch (error) { reject(error); }
        });
        query.on('error', reject);
        query.on('end', (metadata: { fields: { name: string }[]; command: string; rowCount: number }) => {
          try { const set = resultSet(0, metadata.fields.map(field => field.name)); if (/^(INSERT|UPDATE|DELETE|MERGE)$/.test(metadata.command)) set.changed = metadata.rowCount ?? 0; resolve(); } catch (error) { reject(error); }
        });
        database.query(query);
      } else {
        const query = database.query({ sql: input.sql, rowsAsArray: true, ...(readMs ? { timeout:readMs } : {}) });
        query.on('fields', (fields: { name: string }[], index: number) => {
          try { resultSet(index ?? 0, fields.map(field => field.name)); } catch (error) { reject(error); }
        });
        query.on('result', (row: unknown[] | { affectedRows?: number }, index: number) => {
          try { if (Array.isArray(row)) accept(row, index ?? 0); else resultSet(index ?? 0).changed = row.affectedRows ?? 0; } catch (error) { reject(error); }
        });
        query.on('error', reject); query.on('end', resolve);
      }
    });
    if (!write) await request('ROLLBACK');
    const populated = sets.filter(Boolean);
    for (const set of populated) set.elapsedMs = Date.now() - started;
    const first = populated[0] ?? resultSet(0);
    if (populated.length > 1) first.additionalResults = populated.slice(1);
    return first;
  } catch (error) {
    if (stage === 'connect' && classify(error) === 'AUTH_DENIED') {
      throw Object.assign(Error('인증이 거부되었습니다.'), { code: 'AUTH_DENIED' });
    }
    if (action === 'databases' || action === 'schema') {
      const code = classify(error);
      const phase = stage === 'metadata' ? 'SCHEMA' : stage === 'connect' ? 'CONNECT' : 'DRIVER_LOAD';
      throw Object.assign(Error('원격 DB 연결에 실패했습니다.'), { code, ...(code === 'UNKNOWN' ? { stage: phase } : {}) });
    }
    let message = error instanceof Error ? error.message : '원격 DB 작업 오류';
    if (/Cannot find module/.test(message)) message = 'DB 드라이버가 없습니다. 플러그인 폴더에서 npm install --omit=dev --ignore-scripts 후 다시 설치하세요.';
    if (remote.password) message = message.split(remote.password).join('[비밀번호 숨김]');
    throw Error(message + (action === 'query' && write ? ' 쓰기 결과는 다시 조회하여 확인하세요.' : ''));
  } finally {
    // 종료 오류가 이미 분류한 연결 결과를 덮거나 드라이버의 임의 단계를 전달하지 않게 한다.
    if (database) {
      try { if (postgres) await database.end(); else database.destroy(); }
      catch (error) { if (action !== 'databases' && action !== 'schema' && !postgres) throw error; }
    }
  }
}
