# Windows용 Orca에 Database 설치하기

Orca 1.4.327 이상과 Orca CLI가 필요합니다. 아래 절차는 공개 후 사용할 안내입니다. v0.3.0 공개본의 실제 설치는 아직 검증되지 않았습니다. [공개 저장소](https://github.com/Kor-Fresh/fresh-orca-database)에서 출처와 코드를 확인하고 설치 방식 하나를 선택하세요.

## 공개 카탈로그로 설치

1. PowerShell에서 `orca plugin catalog add Kor-Fresh/fresh-orca-database --ref catalog`를 실행합니다. 카탈로그 지문을 확인한 뒤 승인하고 등록 결과의 ID를 기록합니다.
2. `orca plugin install kor-fresh.fresh-orca-database --catalog <catalog-id>`의 `<catalog-id>`를 실제 등록 ID로 바꿔 실행합니다. 설치 지문도 별도로 확인하고 승인합니다.
3. `orca plugin catalog list --json`과 `orca plugin list --json`으로 등록 출처와 설치 상태를 확인합니다.

호스트 정책이 허용한 카탈로그만 자동 업데이트 대상입니다. 패널 자체의 업데이트 조회·설치 기능은 확인되지 않았습니다. `orca plugin update`는 실제 변경을 적용하므로 상태를 조회할 때는 위의 목록 명령을 사용하세요.

## 태그 또는 ZIP으로 수동 설치

- **태그** — `orca plugin install Kor-Fresh/fresh-orca-database@v0.3.0`으로 설치합니다. 개발용 `main`은 `app/`에 소스를 두고 배포 태그는 설치 트리를 루트에 둡니다.
- **ZIP** — [Releases](https://github.com/Kor-Fresh/fresh-orca-database/releases)에서 `fresh-orca-database-0.3.0.zip`과 `SHA256SUMS`를 받습니다. PowerShell에서 `Get-FileHash .\fresh-orca-database-0.3.0.zip -Algorithm SHA256` 결과가 해당 파일의 체크섬과 일치하는지 확인한 뒤 압축을 풉니다. `orca plugin install <dir>`의 `<dir>`를 `orca-plugin.json`이 들어 있는 폴더 경로로 바꿔 실행합니다. 배포본에는 pg 8.16.3과 mysql2 3.15.3 및 런타임 의존성이 포함되므로 별도 npm 설치는 필요 없습니다.

두 방식 모두 신뢰 확인 절차를 따르고 수동으로 업데이트하세요. 승인값을 패키지에 저장하거나 Orca가 관리하는 설치 폴더의 파일을 직접 덮어쓰지 마세요.

## 기존 로컬 폴더 설치만 갱신하기

`local.fresh-orca-database`는 기존 로컬 설치용 키입니다. `orca plugin list --json`에서 해당 키와 `source.reference`의 원본 폴더를 확인합니다. 원본을 백업하고 새 배포 폴더의 내용을 같은 원본 경로에 둔 뒤 `orca plugin update local.fresh-orca-database`를 실행합니다. 복구할 때는 백업한 원본을 되돌리고 같은 갱신 명령을 실행합니다.

동일 키로 카탈로그에 전환하거나 설정과 비밀을 이관하는 공식 경로가 확인되지 않았습니다. 기존 설치는 제거하지 말고 위 방식으로 유지하세요. 공개판 `kor-fresh.fresh-orca-database`는 설치를 별도로 승인하고 설정을 다시 등록해야 합니다.

## 소스에서 재빌드

개발용 저장소의 `app/`에서 Node.js 22.16 이상, npm, tar.exe를 사용합니다. 패키지 다운로드에는 레지스트리 연결 또는 npm 캐시가 필요합니다.

```powershell
npm ci --ignore-scripts
orca plugin types .
npm run check:drivers
npm run typecheck
npm test
npm run build
```

드라이버 검사는 DB에 접속하지 않습니다. 실패하면 빌드 전에 의존성을 확인하세요. 공개 ZIP에는 이 개발용 명령을 실행할 스크립트가 없습니다.

## 설치 후 확인

- **Database → 데이터 소스 추가**에서 SQLite를 선택하고 연습용 SQLite 파일의 절대 경로를 입력합니다. **읽기 전용**을 켠 채 **연결 테스트** 후 **확인 및 연결**을 누릅니다. SQL 콘솔에서 `SELECT 1;`을 실행해 한 행이 반환되는지 확인합니다.
- 원격 연결은 드라이버·호스트·포트·사용자와 필요한 인증 정보를 입력합니다. 새 원격 소스는 TLS가 켜져 있고 서버 인증서 검증은 꺼져 있습니다. 테스트 전에 **SSL / TLS → 서버 인증서 검증**을 켜고 인증서에 맞는 DNS 이름을 사용합니다. 필요하면 사설 CA를 PEM으로 입력합니다. 테스트 후 데이터베이스를 선택하거나 직접 입력하고 연결합니다.
- 테이블이나 뷰를 선택해 미리보기를 확인합니다. 긴 쿼리 중 중지, 연결 포함 10초 제한, CSV 저장과 400px 폭 레이아웃도 확인합니다.
- 다른 Database 패널이 첫 패널의 연결·확인 토큰을 사용할 수 없어야 합니다.
- Orca 워커에 Node.js 22.16 이상과 SQLite용 `node:sqlite` 지원이 필요합니다. 시스템 Node 설치와 별도로 워커 런타임을 확인하세요.

## 접근 권한과 데이터

`trusted-worker`는 사용자 권한으로 파일과 네트워크에 접근합니다. 매니페스트는 `storage:own`과 `secrets:own`을 요청합니다. 원격 서버에는 인증 정보와 SQL이 전송되므로 최소 권한 계정을 사용하세요.

**적용**은 현재 패널에만 반영합니다. **저장**은 연결 설정을 Orca 저장소에, 입력한 비밀번호를 Orca 비밀 저장소에 따로 보관합니다. CA 원문은 저장하지 않으므로 필요하면 같은 CA를 다시 입력하세요. 연결을 끊어도 저장한 비밀번호는 남습니다. 삭제하려면 **저장 비밀번호 삭제**를 사용하세요. SQL·CSV는 Orca 저장 대화상자를 사용하며 저장 API가 없으면 복사할 내용을 표시합니다.

기본 읽기 전용 설정을 해제한 뒤에는 다시 연결해야 합니다. 쓰기 작업은 **변경 허용**을 켜고 매번 대상과 SQL을 확인해야 합니다. 중지·시간 초과 직전에 쓰기가 끝났거나 서버에서 계속될 수 있으므로 재시도 전에 결과를 조회하세요.
