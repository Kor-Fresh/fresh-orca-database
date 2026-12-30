# 검증 범위

## 0.3.0 원격 DB 확장

PostgreSQL 및 MySQL/MariaDB 연결 설정, Worker 드라이버 실행, 객체 목록·정의 조회, SQL·CALL 다중 결과를 추가했다. 단위·회귀 테스트 13개와 공식 생성 SDK 기반 타입 검사를 통과했다. 실제 서버 통합 테스트 3개는 연결 정보가 없어 건너뛰었다. npm 드라이버 다운로드도 EACCES로 실패하여 드라이버 로드·실제 인증·통신 성공을 주장하지 않는다. 소스 ZIP을 받은 환경에서 의존성 설치와 [원격 DB 검증](REMOTE_DATABASES.md)이 필요하다. 아래 5개 테스트 기록은 이전 버전이다.

## 기준

- 사용자 제공 Orca 1.4.327 규약: manifestVersion 2, trusted-worker, src/worker.ts, HTML 패널, Database 제목 및 database 아이콘, publisher 생략.
- 참고 프로젝트 로컬 체크아웃: 참고 프로젝트 두 곳의 manifest, Worker 및 panel 구조.
- `fresh-orca-monitor/.orca/types`의 Orca 생성 SDK 타입으로 `PluginRequests`, `OrcaWorkerApi`, `PanelRequestContext`, `orca.plugin.request`, 선택적 `orca.files.saveAs` 시그니처 확인.
- GitHub 원격 페이지와 현재 Orca CLI에는 이 실행 환경에서 접근하지 못했습니다. 공식 템플릿 생성 명령을 실행했다고 주장하지 않으며, 확인한 worker-panel 구조를 직접 작성했습니다.

## 자동 검사

테스트는 임시 SQLite 파일로 읽기 거부, SQL 여러 문장 거부, 인용된 세미콜론, 외래키, 패널 격리, 일회용 토큰, 연결 교체 후 토큰 무효화, 결과 제한, 정수 정밀도, 취소·시간 초과, CSV 이스케이프와 공식 핸들러 전달을 검증합니다. ZIP에는 현재 플러그인 소스·테스트·문서만 포함하고 Rust 소스·실행 파일·개인 DB·node_modules는 제외합니다.

## 별도 최종 검증 필요

2026-12-30 로컬 검증: Node 22.23.4에서 테스트 5개 통과, TypeScript 5.9.3과 참고 애드온의 Orca 생성 타입 및 Node 22.19.3 타입을 사용한 strict 검사 통과, 소스 변환·문법 검사·ZIP 패키징 성공. 초기 스레드 기반 SQLite 무한 쿼리 중지가 끝나지 않아 실행 프로세스 기반으로 수정하고 전체 테스트의 정상 종료를 확인했다. 테스트 파일은 임시 DB만 사용하며 종료 후 삭제했다.

Orca 1.4.327의 `plugin types / validate / check / install`, 실제 Database 탭 표시, Node SQLite 지원, Orca 패널 저장 대화상자, 원본 앱과 화면·동작의 동일성은 사용자 Orca 환경에서 확인해야 합니다. 로컬 타입 검사나 단위 테스트가 실제 설치 검증을 대신하지 않습니다.

Craft Anything `rebuild_check` 재검사에서는 build가 통과했으나 app-screenshot은 독립 실행 파일이 없다는 이유로 실패했다. 사용자의 명시적 요구가 Orca 내부 애드온이므로 검사 통과용 별도 데스크톱 앱을 추가하지 않는다. 화면 검사는 실제 Orca 패널을 여는 사용자 최종 검증으로 남긴다. 의존성 다운로드가 제한된 환경에서도 빌드되도록 빌드 스크립트는 Node 내장 TypeScript 제거 기능을 사용한다.

## 반복되는 실행 파일 검사 오류

`There's no built program to start yet.`는 이 결과물에서 해결된 오류가 아니다. 현재 Craft 프로젝트는 독립 실행 앱을 검사하지만, 플러그인의 진입점은 Orca가 불러오는 `src/worker.ts`이며 ZIP 자체를 실행하는 방식이 아니다. 공개된 `rebuild_check` 인자는 프로젝트 경로와 대기 시간뿐이어서 여기서 Orca 패널 검사로 전환할 수 없다.

이 차이는 동일 소스를 다시 빌드하거나 실행 파일 이름을 추가해서 해결하지 않는다. 원래 요구대로 애드온만 유지하며, 다음 검증은 실제 Orca에서 설치한 Database 패널을 대상으로 해야 한다. `docs/INSTALL.md`의 공식 CLI 검사 후 연결·SQL 실행·취소를 확인하고, 원본 화면 자료를 확보한 다음 화면을 비교한다. 그 전까지 전체 검사 통과 또는 원본과 동일하다고 표시하지 않는다.
