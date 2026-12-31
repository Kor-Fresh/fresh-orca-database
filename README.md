# Database

English · [한국어](docs/README.ko.md) · [简体中文](docs/README.zh-CN.md)

Browse tables, inspect definitions and run SQL in Orca’s **Database** panel. Connect to a local SQLite file or a PostgreSQL, MySQL or MariaDB server. The panel uses Korean labels. The illustrations below use synthetic data.

## Requirements and installation

- Windows with Orca **1.4.327+** and the Orca CLI. The trusted worker needs **Node.js 22.16+** with `node:sqlite` for SQLite. Check the worker runtime separately from your terminal.

### Git tag installation

For a **new installation**, choose one source. The verified v0.3.4 tag contains the plugin and drivers at its root. The development branch uses `app/`. Review the publisher, repository, files and permissions before approving Orca’s fingerprint.

```text
orca plugin install Kor-Fresh/fresh-orca-database --environment local
```

**Database → 설정 → 업데이트** shows the running version. Git update controls are available starting with v0.3.4.

For a verified local Git installation on Windows, close connections, tabs, forms and other Database panels. Turn **Git 정식판 자동 업데이트** on (default off) to check immediately, on panel startup and every six hours while open. **지금 업데이트** requests one update. Turning it off cancels checks before submission only.

The worker checks the official GitHub release and permissions, then requests installation of the exact commit. This pins the installation. The host’s tag updater no longer follows tags on a commit pin. An approval request, lost reply or mismatch stops resubmission. Do not reinstall or approve automatically.

Check the source and key before proceeding. After the request, reopen Database, compare the version with the panel and verify the commit, unchanged permissions and `running` status. The CLI command below only reads status.

```text
orca plugin list --environment local --json
```

Catalog updates follow the catalog. Switching sources is not a documented migration. Uninstalling deletes plugin data. Keep the existing installation if you need its data. Profiles and saved passwords may require re-entry. Subsequent same-key updates use the same storage namespace, but verify access before relying on it.

### Catalog

Register the catalog, then substitute the returned ID for `<catalog-id>`. Check each approval separately.

```text
orca plugin catalog add Kor-Fresh/fresh-orca-database --ref catalog
orca plugin install kor-fresh.fresh-orca-database --catalog <catalog-id>
```

### Other installation sources

- **ZIP** — From [Releases](https://github.com/Kor-Fresh/fresh-orca-database/releases), download `fresh-orca-database-0.3.4.zip` and `SHA256SUMS`. Match the ZIP’s SHA-256 before extracting. Run `orca plugin install <dir>`, replacing `<dir>` with the extracted folder containing `orca-plugin.json`.
- **Existing local installation** — Keep the original source path for `local.fresh-orca-database`. Back it up, copy the new distribution there and run `orca plugin update local.fresh-orca-database` manually. Keep the existing installation. No official same-key catalog conversion or settings and secrets migration has been confirmed. Approve `kor-fresh.fresh-orca-database` separately and register your settings again.

## Try SQLite locally

In an empty scratch directory, run this PowerShell command with Node.js 22.16+. It creates a three-row fixture and stops if `stock.sqlite` already exists.

```powershell
node -e "const fs=require('node:fs'); fs.closeSync(fs.openSync('stock.sqlite','wx')); const db=new (require('node:sqlite').DatabaseSync)('stock.sqlite'); db.exec('CREATE TABLE stock (sku INTEGER PRIMARY KEY, units INTEGER); INSERT INTO stock VALUES (101,12),(102,4),(103,8)'); db.close()"
```

1. Open **Database → 데이터 소스 추가** (Add data source). Name it `Stock`, choose **SQLite**, enter the absolute path to `stock.sqlite` and leave **읽기 전용** (Read-only) on.
2. Select **연결 테스트** (Test connection), then **확인 및 연결** (Connect). **적용** applies settings to this panel only. **저장** persists them separately.

![Illustration of a read-only SQLite source and connection controls](docs/images/connection.svg)

3. Expand **Stock → main → tables → stock**. Selecting the table loads its preview. Use **구조 및 정의** for details. WHERE and ORDER BY rerun the preview. **결과 내 검색** filters only the rows already loaded.

![Illustration of the Stock object tree and three inventory rows](docs/images/explorer.svg)

4. Open **새 SQL 콘솔** (New SQL console), replace the editor contents and press **Ctrl+Enter**. A selection runs on its own. Run one statement at a time.

```sql
SELECT sku, units
FROM stock
WHERE units < 10
ORDER BY units;
```

Expect `(102, 4)` then `(103, 8)`. Sort by clicking a column heading, drag its edge to resize, or export the current filtered and sorted result set as CSV. You can also open or save SQL files and reuse a tab’s execution history.

![Illustration of the query and its two matching rows](docs/images/console.svg)

## Remote connections and safety

- Choose a driver, enter the host, port and user, then check the security settings below before testing the connection. Choose a database from the returned list when available or enter its name. Available schemas, views and routines depend on the engine and grants. Use the result selector for multiple CALL results.
- **New remote sources enable TLS but leave server certificate verification off.** Before testing or connecting, enable **SSL / TLS → 서버 인증서 검증** and use the certificate’s DNS name. Supply a private CA in PEM format if needed. Unverified TLS allows impersonation. Disabling TLS removes transport encryption.
- **저장** saves source metadata in Orca storage and an entered password separately in Orca secrets. CA contents are excluded. Re-enter the same CA when needed. Use **저장 비밀번호 삭제** to remove a saved password. Disconnecting does not delete it. Keep credentials out of URLs, SQL, history and exports.
- The trusted worker can access files and the network with your user permissions. It requests `storage:own` and `secrets:own`. Remote servers receive connection credentials and SQL. Use a least-privilege account.
- Read-only is on by default. SQLite reads use a read-only file and query-only mode. Remote reads run in a read-only transaction followed by rollback. Functions can still have external effects. To write, turn off read-only, reconnect, enable **변경 허용** and confirm the target and SQL for each write. Check the outcome before retrying a cancelled or timed-out write.

Each query uses a fresh connection. Explicit transactions and session state are unsupported. Allow **10 seconds** per query including connection time, **500 rows / 96 KB** across results and up to **16 result sets**. Use selective conditions and LIMIT.

## Development

Run `npm test`, `npm run typecheck` and `npm run build` in `app/`. See the [development environment](app/environment/README.md). The build replaces `app/output/fresh-orca-database/` and the versioned ZIP. Preserve any recovery copy first.
