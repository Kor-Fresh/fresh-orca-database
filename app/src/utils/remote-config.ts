import type { RemoteConnection } from '../protocol.ts';

export function remoteConfig(input: unknown): RemoteConnection {
  if (!input || typeof input !== 'object') throw Error('원격 연결 설정이 필요합니다.');
  const value = input as Record<string, unknown>;
  if (typeof value.engine !== 'string' || !['postgres', 'mysql', 'mariadb'].includes(value.engine)) throw Error('지원하지 않는 DB 종류입니다.');
  const text = (name: string, maximum: number, required = true) => {
    const field = value[name];
    if (typeof field !== 'string' || field.length > maximum || field.includes('\0') || (required && !field.trim())) throw Error(`연결 설정을 확인하세요: ${name}`);
    return field;
  };
  const host = text('host', 253).trim();
  if (!/^[a-zA-Z0-9.:_-]+$/.test(host)) throw Error('호스트 이름 또는 IP만 입력하세요. URL·소켓 경로는 허용하지 않습니다.');
  if (!Number.isInteger(value.port) || Number(value.port) < 1 || Number(value.port) > 65535) throw Error('포트는 1~65535 사이 정수여야 합니다.');
  if (typeof value.tls !== 'boolean') throw Error('TLS 사용 여부를 지정하세요.');
  if (value.verifyCertificate !== undefined && typeof value.verifyCertificate !== 'boolean') throw Error('인증서 검증 여부를 확인하세요.');
  const verifyCertificate = value.verifyCertificate !== false;
  const ca = value.ca === undefined ? undefined : text('ca', 64000, false);
  const database = value.database === undefined || value.database === '' ? undefined : text('database', 128);
  return { engine: value.engine as RemoteConnection['engine'], host, port: Number(value.port), database, user: text('user', 128), password: text('password', 4096, false), tls: value.tls, verifyCertificate, ca: value.tls && verifyCertificate && ca ? ca : undefined };
}

export function remoteLabel(config: RemoteConnection): string {
  const database = config.database || (config.engine === 'postgres' ? 'postgres' : '');
  return `${config.engine} · ${config.host}:${config.port}${database ? '/' + database : ''}`;
}
