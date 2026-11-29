# src/main/data —— 数据层（Data）

**本层是整个应用里唯一打开 SQLite、唯一执行 SQL、唯一迁移 schema 的地方。**
P2-T02 落地实现；对外只暴露语义化方法，不暴露「裸 SQL 执行器」。

## 一、文件清单（P2-T02）

| 文件 | 干什么 |
|---|---|
| `db.ts` | 开库：PRAGMA（外键 / 日志模式 / busy_timeout）、启动自动迁移、`DbStatus` 快照 |
| `migrate.ts` | 迁移器：读 `db/schema.sql` 并执行；维护 `schema_version`（与 `db/migrate.py` 同名同构） |
| `queries.ts` | 语义化查询：`listCharacters` / `listEpisodes` / 两个 count |
| `introspect.ts` | schema 自省：表 / 列 / 外键 / 索引 / 触发器 / 建表原文（只读） |
| `index.ts` | 本层唯一出口；壳层只许 `import ... from '@main/data'` |

## 二、与任务书的偏差（**两处，都是故意的**）

### 偏差 1：落点路径

| | 路径 |
|---|---|
| `docs/tasks/phase-2-shell-theme-settings.json` P2-T02 的 deliverables 写的是 | `apps/desktop/src/main/db.ts` |
| **`docs/arch/01-layering.md`（分层定稿，优先级更高）钉的是** | `apps/desktop/src/main/data/` |

**按分层定稿走**，实现落在 `src/main/data/db.ts`（+ 同目录三个文件）。
理由：任务书写 deliverables 时早于分层定稿；P2-T01 已经把 `src/main/data/` 作为数据层的家建好了，
现在再把 `db.ts` 丢在 `src/main/` 根上就等于**同时存在两个数据层入口**，
以后 `gateway/` 也会按同一约定落地，边界会烂。

### 偏差 2：WAL 默认关掉

任务书 step 3 写「开启外键约束与 WAL」；本实现 **默认 `journal_mode = DELETE`**，理由：

* 开发期库文件在 **这块 exFAT 移动盘**（工作区根，盘符会变：见过 `D:\916` 与 `E:\916`）上。WAL 要 `-wal` + `-shm` 两个伴生文件，
  其中 `-shm` 靠**共享内存映射**工作；exFAT / 可移动盘 / 网络盘上官方与社区都明确不建议。
* `db/schema.sql` 与 `db/README.md` 早就把这条写死了：「日志模式保持默认 DELETE」——
  Python 侧一直是 DELETE，TS 侧开 WAL 会让**同一个库被两个进程用两种日志模式打开**。
* 想开也留了口子：`MYAVE_JOURNAL=wal`（`db.ts` 的 `resolveJournalMode()`，取值走白名单，不拼 SQL）。
  打包版库已落 `<app.getPath('userData')>/myave.db`；该目录由 Electron/系统配置决定，不等同于 `%LOCALAPPDATA%`，不据此假定文件系统或默认开启 WAL。

**外键是硬要求，默认就开**：`PRAGMA foreign_keys = ON`，每个连接自己开。
另外 `openDatabase()` 会跑一次**外键探针**（SAVEPOINT 里插一条非法 `episode_id`，结束即回滚），
`DbStatus.foreignKeysEnforced` 就是这个探针的结果 —— 不是「我设了」，是「我真拦住了」。

## 三、路径约定（与 `db/migrate.py` 对齐）

| | 优先级 |
|---|---|
| 库文件 | `MYAVE_DB` 环境变量 ＞ 开发期 `<仓库根>/db/myave.db` ＞ 打包后 `<app.getPath('userData')>/myave.db` |
| `schema.sql` | 开发期 `<仓库根>/db/schema.sql`（从 `appPath` / `cwd` 往上找 `.git` 祖先） ＞ 打包后 `<resources>/db/schema.sql` |

路径解析写在**壳层** `src/main/data-paths.ts`（因为要拿 `app.getAppPath()` / `process.resourcesPath`），
本层只接路径 —— 分层定稿禁止数据层 import electron。
开发期默认路径对齐；指定相同 `MYAVE_DB` 时可接手同一库。打包默认位置由 Electron 决定。

## 四、单一真相源

**本目录里没有一行建表 DDL。** 六表 + 索引 + FTS5 + 触发器的定义只存在于 `db/schema.sql`，
TS 侧只负责「读它、执行它、记版本」。改结构 = 改 `schema.sql` + 升版本号（`migrate.ts` 与 `migrate.py` 同步）。

迁移为什么用 TS 重写而不是 `spawn python`：**打包后的应用里没有 Python**，迁移必须能独立完成。

## 五、硬性禁止

* 不许 import 任何 UI / Electron 模块（不许 `import { app } from 'electron'`，不许碰 BrowserWindow）。
* 不许暴露任意 SQL 执行接口；渲染层只能走 preload 白名单通道 → main → 本层。
* 不许把密钥放进库：密钥走 DPAPI（P1-T06）。
* 不许在本层复制 schema（见第四节）。
