import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
export function typescript() {
  return process.env.TYPESCRIPT_PATH ? require(process.env.TYPESCRIPT_PATH) : require('typescript');
}
