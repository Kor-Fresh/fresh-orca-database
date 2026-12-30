export type RemoteConnection = { engine: 'postgres' | 'mysql' | 'mariadb'; host: string; port: number; database?: string; user: string; password: string; tls: boolean; verifyCertificate?: boolean; ca?: string };
export type RemoteTestResult = { ok: true; databases: string[]; databaseListUnavailable?: boolean };
export const connectionErrorCodes = ['DRIVER_LOAD', 'DNS', 'NETWORK', 'TIMEOUT', 'TLS', 'AUTH_DENIED', 'DB_PERMISSION', 'DB_NOT_FOUND', 'CONNECTION_LIMIT', 'HOST_BLOCKED', 'HOST_NOT_ALLOWED', 'CHILD_EXIT', 'SCHEMA_LIMIT', 'SCHEMA_QUERY', 'INVALID_RESPONSE', 'UNKNOWN'] as const;
export const connectionErrorStages = ['DRIVER_LOAD', 'CONNECT', 'SCHEMA', 'CHILD_PROCESS'] as const;
export type ConnectionErrorStage = typeof connectionErrorStages[number];
export type ConnectionErrorCode = typeof connectionErrorCodes[number];
export type CredentialErrorCode = 'CREDENTIAL_INVALID' | 'CREDENTIAL_NOT_FOUND' | 'CREDENTIAL_STORAGE';
export type CredentialFailure = { ok: false; code: CredentialErrorCode };
export type CredentialReference = { sourceId: string; credentialRef: string };
export type SaveCredentialInput = { sourceId: string; remote: RemoteConnection; readOnly: boolean };
export type ConnectionFailure = { ok: false; code: ConnectionErrorCode | CredentialErrorCode; stage?: ConnectionErrorStage };
export type ConnectionTestResult = RemoteTestResult | { ok: true; databases?: never; databaseListUnavailable?: never };
export type ConnectionInput = { path: string; remote?: RemoteConnection; readOnly?: boolean } & Partial<CredentialReference>;
export type Table = { name: string; kind: string; ddl: string; key?: string; schema?: string; previewSql?: string };
export type ConnectionInfo = { id: string; label: string; demo: boolean; tables: Table[] };
export type QueryResult = {
  columns: string[]; rows: (string | null)[][]; elapsedMs: number;
  truncated: boolean; changed: number; readOnly: boolean;
  additionalResults?: QueryResult[];
};
export type WriteTicket = { token: string; sql: string; label: string; expiresAt: number };

declare module 'orca' {
  interface PluginRequests {
    'database.saveCredential': { input: SaveCredentialInput; output: { ok: true; credentialRef: string } | CredentialFailure };
    'database.removeCredential': { input: CredentialReference; output: { ok: true } | CredentialFailure };
    'database.connect': { input: ConnectionInput; output: ConnectionInfo | ConnectionFailure };
    'database.testConnection': { input: ConnectionInput; output: ConnectionTestResult | ConnectionFailure };
    'database.refresh': { input: { connectionId: string }; output: ConnectionInfo };
    'database.describe': { input: { connectionId: string; key: string }; output: string };
    'database.disconnect': { output: null };
    'database.query': { input: { connectionId: string; sql: string }; output: QueryResult };
    'database.prepareWrite': { input: { connectionId: string; sql: string }; output: WriteTicket };
    'database.commitWrite': { input: { token: string }; output: QueryResult };
    'database.cancel': { output: null };
  }
}
