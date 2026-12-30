# Database — Orca 애드온

Orca 1.4.327 이상 Windows 환경의 우측 **Database** 패널용 플러그인입니다. 독립 데스크톱 앱을 실행하지 않습니다. [설치 안내](docs/INSTALL.md)와 [검증 기록](docs/VERIFICATION.md)을 참고하세요.

PostgreSQL, MySQL/MariaDB 원격 연결 및 SQLite 파일을 지원하도록 구현했습니다. 스키마·테이블·뷰·프로시저·함수 목록, 객체 정의, SQL 한 문장 실행, CALL의 다중 결과 선택, 결과 필터, SQL 파일 열기·저장, CSV 저장과 실행 기록을 제공합니다. DML/DDL/CALL을 실행하려면 기본 읽기 전용 설정을 끄고 다시 연결한 뒤 변경 허용을 선택하고 매번 SQL과 대상 DB를 확인해야 합니다. 배포본에는 pg 8.16.3과 mysql2 3.15.3이 포함됩니다. 실제 서버 연결은 별도 검증이 필요합니다.

TypeScript + HTML/CSS 패널이 공식 `orca.plugin.request`로 요청하며 `src/worker.ts`의 `orca.panels.handle`이 처리합니다. DB 연산은 Worker가 관리하는 별도 Node 프로세스에서 처리합니다. 셸을 사용하지 않고 SQL·비밀번호는 표준입력으로 전달합니다. 원격 드라이버는 플러그인 루트의 `node_modules`에서 로드합니다. **Orca Worker에 Node.js 22.16 이상, SQLite에는 `node:sqlite`가 필요하며 실제 Orca 내 지원 여부는 최종 확인해야 합니다.**

명시적 트랜잭션·세션 유지, SSH 터널, 다이어그램, 자동 완성, 셀 직접 편집은 미지원입니다. 쿼리마다 연결을 열고 닫으며 제한은 연결 포함 10초입니다. 전체 결과 제한은 500행·96KB이며 CALL 결과는 최대 16개 집합입니다. CSV는 현재 결과 집합에 검색과 정렬을 적용한 행을 내보냅니다. NULL은 빈 칸, 수식 가능 문자열은 작은따옴표를 앞에 붙입니다. [원격 DB 사용과 검증](docs/REMOTE_DATABASES.md)을 참고하세요.

`npm test`, `npm run typecheck`, `npm run build`로 검증·패키징합니다. 빌드 결과는 `output/fresh-orca-database/`와 버전별 ZIP입니다. 과거 Rust 구현은 개발 기록으로만 남기며 설치 패키지에 포함하지 않습니다.
