# 개발 환경

작업 위치는 `app/`입니다. Node.js 22.16 이상과 Orca 1.4.327 이상을 사용합니다. 이 디렉터리에 접속 정보나 인증 파일을 넣지 마세요.

1. `npm ci --ignore-scripts --no-audit --no-fund`로 잠금 파일의 의존성을 준비합니다. 캐시가 준비된 오프라인 환경에서는 `--offline`을 추가합니다.
2. `orca plugin types .`로 `.orca/types/tsconfig.json`과 SDK 타입을 생성합니다. `npm run typecheck`는 프로젝트의 TypeScript와 Node 타입을 사용합니다.
3. 합성 회귀 검사는 `node --experimental-strip-types --test tests/database.test.ts tests/drivers.test.ts tests/remote.test.ts tests/request.test.ts tests/test-connection.test.ts tests/worker.test.ts`로 실행합니다. SDK 계약 검사는 `ORCA_TEST_SDK_SHARED`에 설치한 Orca의 `resources/app.asar.unpacked/out/shared` 경로가 필요합니다. 실제 서버용 `remote.integration.test.ts`는 별도입니다. 브라우저 검사는 `npm run test:panel`로 별도 실행합니다. 1단계에서 개발 의존성 `playwright-core` 1.58.2가 설치되며 이 검사를 실행할 환경에는 Google Chrome이 별도로 필요합니다. 두 도구는 플러그인 사용자에게 필요하지 않습니다.
4. `npm run build`는 매니페스트 버전을 배포 패널에 반영합니다. 오프라인 빌드는 npm의 오프라인 모드를 켜고 실행합니다. `orca plugin validate output/fresh-orca-database`, `orca plugin check output/fresh-orca-database`, `orca plugin inspect output/fresh-orca-database`로 검증합니다.
