import type { ConsoleTarget, RemoteConnection, Table } from '../protocol.ts';

// 탭을 만드는 시점에만 결정한다. 다른 소스의 탭이나 검색 결과는 참조하지 않는다.
export function consoleTarget(sourceId: string, remote: Omit<RemoteConnection,'password'> | undefined,
  tables: Table[], selected?: string): ConsoleTarget | undefined {
  if (!remote || remote.engine === 'postgres') return;
  const names = new Set(tables.map(t => t.schema).filter((s): s is string => !!s));
  const database = remote.database || (selected && names.has(selected) ? selected :
    names.size === 1 ? [...names][0] : undefined);
  return database ? {sourceId,database} : undefined;
}
