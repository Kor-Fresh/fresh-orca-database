import { resolve } from 'node:path';
import { typescript } from './tooling.mjs';
const ts = typescript();
const root = resolve(import.meta.dirname, '..');
const sdk = resolve(process.env.ORCA_TYPES_DIR || resolve(root, '.orca/types'));
const nodeTypes = resolve(process.env.NODE_TYPES_DIR || resolve(root, 'node_modules/@types'));
const config = ts.parseJsonConfigFileContent({ compilerOptions: {
  strict: true, noEmit: true, target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler',
  allowImportingTsExtensions: true, isolatedModules: true, skipLibCheck: true,
  lib: ['ES2022', 'DOM'], typeRoots: [sdk, nodeTypes],
  types: ['node','orca','orca-host','orca-frame','orca-worker','orca-services']
}, include: ['src/**/*.ts', 'tests/**/*.ts'] }, ts.sys, root);
const program = ts.createProgram(config.fileNames, config.options);
const diagnostics = [...config.errors, ...ts.getPreEmitDiagnostics(program)];
if (diagnostics.length) {
  console.error(ts.formatDiagnosticsWithColorAndContext(diagnostics, { getCurrentDirectory: () => root, getCanonicalFileName: value => value, getNewLine: () => '\n' }));
  process.exit(1);
}
console.log('Orca 생성 SDK 타입 및 Node 타입 검사 통과');
