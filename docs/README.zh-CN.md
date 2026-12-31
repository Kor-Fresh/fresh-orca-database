# Database

[English](../README.md) · [한국어](README.ko.md) · 简体中文

在 Orca 的 **Database** 面板中连接 SQLite 文件或 PostgreSQL、MySQL、MariaDB 服务器，浏览表、查看对象定义并运行 SQL。面板使用韩文，下方插图仅使用模拟数据。

## 环境与安装

需要 Windows、Orca **1.4.327 或更高版本**及 Orca CLI。请单独确认受信任的工作进程支持 **Node.js 22.16 或更高版本**。SQLite 还需要 `node:sqlite`。

### 通过 Git 标签安装

**首次安装**时请选择一个来源。v0.3.4 标签的根目录包含插件和驱动程序，开发分支的源代码位于 `app/`。请核对 Orca 显示的发布者、仓库、文件、权限和批准指纹。

```text
orca plugin install Kor-Fresh/fresh-orca-database --environment local
```

在 **Database → 설정 → 업데이트** 查看运行版本。Git 更新功能从 v0.3.4 开始提供。

在 Windows 上验证本地 Git 安装后，请关闭连接、标签页、表单和其他 Database 面板。**Git 정식판 자동 업데이트** 默认关闭。开启后立即检查，打开面板时及保持打开期间每六小时检查一次。**지금 업데이트** 仅请求一次更新。关闭开关只能取消尚未提交的请求。

工作进程核对官方 GitHub 正式版和权限后，请求安装指定提交。此后版本固定在该提交，主机不再自动跟随标签。若要求批准、响应丢失或核对失败，将停止重复提交。请勿擅自重装或自动批准。

先检查来源和插件标识。提交后重新打开 Database，核对面板版本、提交、权限和 `running` 状态。以下命令仅查询状态。

```text
orca plugin list --environment local --json
```

插件目录安装跟随目录版本。首次切换来源时无法保证数据迁移。卸载会删除插件数据，如需保留数据请保留原安装。可能需要重新录入配置和密码。后续同一标识的更新使用相同的存储空间，请确认仍能访问。

### 插件目录

注册后将 `<catalog-id>` 替换为返回的 ID。每一步都要检查批准指纹。

```text
orca plugin catalog add Kor-Fresh/fresh-orca-database --ref catalog
orca plugin install kor-fresh.fresh-orca-database --catalog <catalog-id>
```

### 其他安装来源

- **ZIP** — 从 [Releases](https://github.com/Kor-Fresh/fresh-orca-database/releases) 下载 `fresh-orca-database-0.3.4.zip` 和 `SHA256SUMS`，核对 ZIP 的 SHA-256 后解压。将 `orca plugin install <dir>` 中的 `<dir>` 替换为包含 `orca-plugin.json` 的文件夹再执行。
- **已有本地安装** — 保留 `local.fresh-orca-database`，备份原安装源文件夹，将新版文件复制到原路径，再手动执行 `orca plugin update local.fresh-orca-database`。尚未确认可沿用原标识切换到插件目录或迁移设置和密钥的官方方式。公开版 `kor-fresh.fresh-orca-database` 需要单独批准安装并重新配置，不会自动移除旧版。

## 用 SQLite 试一试

在空的练习文件夹中，使用 Node.js 22.16 或更高版本运行以下 PowerShell 命令。它会创建三行模拟数据。如果 `stock.sqlite` 已存在，命令会停止。

```powershell
node -e "const fs=require('node:fs'); fs.closeSync(fs.openSync('stock.sqlite','wx')); const db=new (require('node:sqlite').DatabaseSync)('stock.sqlite'); db.exec('CREATE TABLE stock (sku INTEGER PRIMARY KEY, units INTEGER); INSERT INTO stock VALUES (101,12),(102,4),(103,8)'); db.close()"
```

1. 打开 **Database → 데이터 소스 추가**（添加数据源），命名为 `Stock`，选择 **SQLite**，输入 `stock.sqlite` 的绝对路径，保持 **읽기 전용**（只读）开启。
2. 先点 **연결 테스트**（测试连接），再点 **확인 및 연결**（确认并连接）。**적용** 仅应用于当前面板，**저장** 会保存到本机。

![只读 SQLite 连接示意图](images/connection.svg)

3. 展开 **Stock → main → tables → stock**，选择表即可预览数据。点击 **구조 및 정의** 查看结构和定义。应用 WHERE 或 ORDER BY 会重新查询，**결과 내 검색** 仅筛选已加载的行。

![对象树及三行模拟库存数据](images/explorer.svg)

4. 打开 **새 SQL 콘솔**（新建 SQL 控制台），用以下 SQL 替换编辑器内容，按 **Ctrl+Enter**。若已选中文本，则只运行选中部分。每次执行一条语句。

```sql
SELECT sku, units
FROM stock
WHERE units < 10
ORDER BY units;
```

预期依次返回 `(102, 4)` 和 `(103, 8)`。点击列标题排序，拖动列边界调整宽度。当前结果集可按筛选和排序后的顺序导出为 CSV。还可打开和保存 SQL 文件，或复用当前标签页的执行历史。

![查询库存少于十件的两行结果示意图](images/console.svg)

## 远程连接与安全

- 选择驱动，填写主机、端口和用户名，确认下方安全设置后测试连接。从返回的列表选择数据库或手动输入名称。可见的模式、视图和例程取决于引擎和权限。CALL 返回多个结果集时可用选择器切换。
- **新建远程连接默认启用 TLS，但不验证服务器证书。** 测试或连接前请开启 **SSL / TLS → 서버 인증서 검증**，使用与证书匹配的 DNS 名称。需要时输入 PEM 格式的私有 CA。关闭验证可能遭遇服务器冒充，关闭 TLS 则失去传输加密。
- **저장** 会把设置写入 Orca 存储，将输入的密码单独写入 Orca 密钥存储。CA 原文不会保存，必要时请重新输入同一 CA。断开连接不会删除密码。使用 **저장 비밀번호 삭제** 删除已保存的密码。不要在 URL、SQL、历史记录或导出文件中留下凭据。
- 受信任的工作进程以当前用户权限访问文件和网络，并请求 `storage:own` 和 `secrets:own`。远程服务器会收到凭据和 SQL，请使用最小权限账户。
- 默认只读。SQLite 以只读方式打开文件并启用仅查询模式。远程读取在只读事务中执行，随后回滚。函数仍可能产生外部副作用。如需写入，请关闭只读并重新连接，勾选 **변경 허용**，每次核对目标和 SQL 后确认。取消或超时后，请先检查是否已生效再重试。

每次查询使用新连接，不保留会话状态，也不支持显式事务。每次查询含连接限 **10 秒**，所有结果合计最多 **500 行 / 96 KB**，最多 **16 个结果集**。建议使用筛选条件和 LIMIT。

## 开发

在 `app/` 中运行 `npm test`、`npm run typecheck` 和 `npm run build`。参见[开发环境](../app/environment/README.md)。构建会替换 `app/output/fresh-orca-database/` 和对应版本的 ZIP，请先保留备份。
