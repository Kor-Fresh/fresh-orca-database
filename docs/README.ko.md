# Database

[English](../README.md) · 한국어 · [简体中文](README.zh-CN.md)

Orca의 **Database** 패널에서 SQLite 파일이나 PostgreSQL, MySQL, MariaDB 서버에 연결해 테이블을 탐색하고 객체 정의를 확인하며 SQL을 실행합니다. 아래 삽화의 데이터는 모두 예시용입니다.

## 요구 사항과 설치

Windows에서 Orca **1.4.327 이상**과 Orca CLI가 필요합니다. 신뢰된 워커의 **Node.js 22.16 이상** 지원 여부를 터미널과 별도로 확인하세요. SQLite에는 `node:sqlite`가 필요합니다.

### Git 태그 설치

**신규 설치** 시 출처를 하나만 선택하세요. v0.3.4 태그는 루트에 플러그인과 드라이버가 있고 개발용 `main`은 `app/`에 소스가 있습니다. Orca가 제시한 발행자·저장소·파일·권한과 승인 지문을 검토하세요.

```text
orca plugin install Kor-Fresh/fresh-orca-database --environment local
```

**Database → 설정 → 업데이트**에서 실행 버전을 확인합니다. Git 업데이트 기능은 v0.3.4부터 사용할 수 있습니다.

Windows의 검증된 로컬 Git 설치에서 연결·탭·폼과 다른 Database 패널을 닫으세요. **Git 정식판 자동 업데이트**는 기본 꺼짐입니다. 켜면 즉시, 패널을 열 때와 열린 동안 6시간마다 확인합니다. **지금 업데이트**는 한 번만 요청합니다. 끄기는 제출 전까지만 취소합니다.

워커는 공식 GitHub 정식판과 권한을 확인하고 정확한 커밋으로 설치를 요청합니다. 이후 커밋에 고정되어 호스트의 태그 갱신은 더 이상 새 태그를 따라가지 않습니다. 승인 요청·응답 유실·대조 실패 시 재제출을 중단합니다. 임의로 재설치하거나 자동 승인하지 마세요.

먼저 출처와 키를 확인하세요. 요청 후 Database를 다시 열고 패널 버전과 커밋·동일 권한·`running` 상태를 대조하세요. 다음은 조회 전용 명령입니다.

```text
orca plugin list --environment local --json
```

카탈로그 설치는 카탈로그 제공판을 따릅니다. 최초 출처 전환 시 데이터 이전은 보장되지 않습니다. 제거하면 플러그인 데이터가 삭제되므로 보존이 필요하면 기존 설치를 유지하세요. 프로필과 암호를 다시 등록해야 할 수 있습니다. 이후 같은 키 갱신은 같은 저장 영역을 사용하지만 실제 접근 여부를 확인하세요.

### 카탈로그

카탈로그 등록 후 `<catalog-id>`를 반환된 ID로 바꾸세요. 두 단계에서 각각 승인 지문을 확인하세요.

```text
orca plugin catalog add Kor-Fresh/fresh-orca-database --ref catalog
orca plugin install kor-fresh.fresh-orca-database --catalog <catalog-id>
```

### 다른 설치 출처

- **ZIP** — [Releases](https://github.com/Kor-Fresh/fresh-orca-database/releases)에서 `fresh-orca-database-0.3.4.zip`과 `SHA256SUMS`를 받으세요. ZIP의 SHA-256 값이 일치하면 압축을 풀고 `orca plugin install <dir>`의 `<dir>`를 `orca-plugin.json`이 있는 폴더로 바꿔 실행하세요.
- **기존 로컬 설치** — `local.fresh-orca-database`의 기존 설치 원본을 백업하고 같은 경로에 새 배포 폴더 내용을 복사한 뒤 `orca plugin update local.fresh-orca-database`를 수동 실행하세요. 동일 키로 카탈로그에 전환하거나 설정·비밀을 이관하는 공식 절차가 확인되지 않았으므로 기존 항목을 제거하지 마세요. 공개판 `kor-fresh.fresh-orca-database`는 설치를 별도로 승인하고 설정을 다시 등록해야 합니다.

## SQLite로 시작하기

빈 연습 폴더에서 Node.js 22.16 이상으로 아래 PowerShell 명령을 실행하세요. 세 행을 가진 예제 파일을 만들며 `stock.sqlite`가 이미 있으면 중단합니다.

```powershell
node -e "const fs=require('node:fs'); fs.closeSync(fs.openSync('stock.sqlite','wx')); const db=new (require('node:sqlite').DatabaseSync)('stock.sqlite'); db.exec('CREATE TABLE stock (sku INTEGER PRIMARY KEY, units INTEGER); INSERT INTO stock VALUES (101,12),(102,4),(103,8)'); db.close()"
```

1. **Database → 데이터 소스 추가**에서 이름을 `Stock`으로 입력하고 **SQLite**를 선택하세요. `stock.sqlite`의 절대 경로를 입력하고 **읽기 전용**을 켜 두세요.
2. **연결 테스트** 후 **확인 및 연결**을 누르세요. **적용**은 현재 패널에만 반영하고 **저장**은 설정을 기기에 남깁니다.

![읽기 전용 SQLite 연결 예시](images/connection.svg)

3. **Stock → main → tables → stock**을 펼쳐 테이블을 선택하면 미리보기가 열립니다. **구조 및 정의**에서 상세 정보를 확인하세요. WHERE와 ORDER BY를 적용하면 다시 조회합니다. **결과 내 검색**은 이미 불러온 행만 거릅니다.

![예제 테이블 탐색기와 재고 세 행](images/explorer.svg)

4. **새 SQL 콘솔**을 열어 내용을 아래 SQL로 교체하고 **Ctrl+Enter**를 누르세요. 선택 영역이 있으면 그 부분만 실행합니다. 한 번에 한 문장씩 실행하세요.

```sql
SELECT sku, units
FROM stock
WHERE units < 10
ORDER BY units;
```

결과는 `(102, 4)`, `(103, 8)` 순서입니다. 열 이름을 눌러 정렬하고 경계를 끌어 너비를 조절하세요. 현재 결과 집합을 검색과 정렬이 반영된 순서로 CSV에 저장할 수 있습니다. SQL 파일 열기·저장과 탭별 실행 기록도 지원합니다.

![재고 10개 미만인 두 행을 조회한 SQL 콘솔 예시](images/console.svg)

## 원격 연결과 안전한 사용

- 드라이버, 호스트, 포트, 사용자를 지정하고 아래 보안 설정을 확인한 뒤 연결을 테스트하세요. 반환된 목록에서 데이터베이스를 고르거나 직접 입력하세요. 스키마·뷰·루틴의 표시 범위는 엔진과 권한에 따라 달라집니다. CALL 결과가 여러 개면 결과 집합 선택기로 전환하세요.
- **새 원격 연결은 TLS가 켜져 있고 서버 인증서 검증은 꺼져 있습니다.** 테스트나 연결 전에 **SSL / TLS → 서버 인증서 검증**을 켜고 인증서와 일치하는 DNS 이름을 쓰세요. 필요하면 사설 CA를 PEM으로 입력하세요. 검증을 끄면 서버 사칭 위험이 있고 TLS를 끄면 전송이 암호화되지 않습니다.
- **저장**은 설정을 Orca 저장소에, 입력한 비밀번호를 Orca 비밀 저장소에 따로 보관합니다. CA 원문은 저장하지 않으므로 필요할 때 같은 CA를 다시 입력하세요. 연결을 끊어도 비밀번호는 남습니다. 지우려면 **저장 비밀번호 삭제**를 사용하세요. URL·SQL·기록·내보내기 파일에 인증 정보를 남기지 마세요.
- 신뢰된 워커는 사용자 권한으로 파일과 네트워크에 접근하며 `storage:own`, `secrets:own`을 요청합니다. 원격 서버에 인증 정보와 SQL을 전송하므로 최소 권한 계정을 사용하세요.
- 기본값은 읽기 전용입니다. SQLite는 파일을 읽기 전용으로 열고 쿼리 전용 모드를 적용합니다. 원격 조회는 읽기 전용 트랜잭션에서 실행한 뒤 롤백합니다. 함수의 외부 부작용까지 막지는 못합니다. 쓰려면 읽기 전용을 끄고 다시 연결한 후 **변경 허용**을 선택하고 매번 대상과 SQL을 확인하세요. 중지·시간 초과 후에는 재시도 전에 반영 여부를 조회하세요.

쿼리마다 새로 연결하며 명시적 트랜잭션과 세션 상태 유지는 지원하지 않습니다. 연결을 포함해 **10초**, 결과 전체 **500행 / 96KB**, 최대 **16개 결과 집합**으로 제한됩니다. 조건과 LIMIT로 조회량을 줄이세요.

## 개발

`app/`에서 `npm test`, `npm run typecheck`, `npm run build`를 실행합니다. [개발 환경](../app/environment/README.md)을 참고하세요. 빌드는 `app/output/fresh-orca-database/`와 버전별 ZIP을 교체하므로 먼저 복구본을 보존하세요.
