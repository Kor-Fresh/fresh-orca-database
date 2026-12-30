import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { executeJob } from '../src/utils/database.ts';
import { remoteJob } from '../src/utils/remote-job.ts';

// 제품 자식 프로세스에서 실행되므로 외부 변수에 의존하지 않는다.
async function inspectDrivers({ root }) {
  const { realpathSync } = require('node:fs');
  const { registerHooks, globalPaths } = require('node:module');
  const { relative, isAbsolute, sep } = require('node:path');
  const { fileURLToPath } = require('node:url');
  if (realpathSync('.') !== root || process.env.NODE_PATH || globalPaths.length) {
    throw Error('플러그인 실행 경로나 모듈 검색 환경이 격리되지 않았습니다.');
  }
  // 상위 폴더나 심볼릭 링크를 통한 간접 의존성도 실행 전에 차단한다.
  registerHooks({
    resolve(name, context, next) {
      const result = next(name, context);
      if (result.url.startsWith('node:')) return result;
      const file = realpathSync(fileURLToPath(result.url));
      const path = relative(root, file);
      if (isAbsolute(path) || !path.startsWith('node_modules' + sep)) {
        throw Error('배포 폴더 외부 모듈: ' + file);
      }
      return result;
    }
  });
  const paths = {};
  for (const [name, methods] of Object.entries({
    pg: ['Client', 'Query'],
    mysql2: ['createConnection'],
    'mysql2/promise': ['createConnection']
  })) {
    const driver = require(name);
    paths[name] = realpathSync(require.resolve(name));
    for (const method of methods) {
      if (typeof driver[method] !== 'function') throw Error('필수 API 누락: ' + name + '.' + method);
    }
  }
  return paths;
}

// 검사 전용 프로세스에서 연결 작업의 직렬화만 대체하고 제품과 동일한 자식 실행 경로를 쓴다.
delete process.env.NODE_PATH;
process.env.NODE_OPTIONS = '--no-global-search-paths';
remoteJob.toString = () => inspectDrivers.toString();
try {
  const root = realpathSync(resolve(import.meta.dirname, '..'));
  const paths = await executeJob({ remote: {}, root });
  console.log(JSON.stringify(paths));
} catch (error) {
  console.error('드라이버 검사 실패:', error.message);
  process.exitCode = 1;
}
