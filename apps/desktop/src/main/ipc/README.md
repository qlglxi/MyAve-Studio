# src/main/ipc —— IPC 注册约定（白名单式）

## 规矩

1. **白名单式注册**：一个通道名一个 handler，一一对应。通道名全部集中在
   `src/shared/ipc-channels.ts` 的 `IpcChannel` 常量表里，三边（main / preload / renderer）
   只引用常量，不许写裸字符串。
2. **禁止通用 SQL 透传**：不许出现把 SQL 字符串从渲染层带进来的口子。
   渲染层要什么数据，就在这里定义一个有名有姓的方法。
3. **handler 不接收渲染层递来的可变参数**：现有四条通道全部零参数。
   渲染层能表达「要哪份数据」，表达不了「怎么查」。
4. **禁止文件系统透传**：不许把 `fs.readFile` 包一层丢给渲染层。
5. **禁止把密钥交给渲染层**：密钥相关通道最多返回 `hasKey` 这类布尔/状态。
6. 返回值必须是 `src/shared/types.ts` 里声明过的类型，让三边类型对齐。

## 文件

| 文件 | 内容 |
|---|---|
| `index.ts` | 注册总入口 `registerIpcHandlers(dbContext)`，返回 `dispose()` 便于摘掉 |
| `app-info.ts` | `app:info` |
| `db.ts` | 三条数据通道；`DbContext`（库句柄或开库失败原因）也定义在这里 |

## 通道清单（P2-T02 后）

| 通道 | 方向 | 参数 | 返回 | 语义 |
|---|---|---|---|---|
| `app:info` | renderer → main（invoke） | 无 | `AppInfo` | 应用名 / 版本 / electron / node / isDev（脚手架自检用） |
| `db:status` | 同上 | 无 | `DbStatus` | schema 版本 + 表清单 + 各表行数 + 两处探针结论 |
| `db:list-characters` | 同上 | 无 | `CharacterSummary[]` | 角色列表（10 名默认角色 + 之后自建） |
| `db:list-episodes` | 同上 | 无 | `EpisodeSummary[]` | 两季共 26 集骨架 |

`db:status` 里的 `foreignKeysEnforced` 是**实测**结论：handler 每次都会在 SAVEPOINT 里
插一条非法 `episode_id` 看 SQLite 拒不拒，跑完回滚，不留痕。

## 开库失败怎么办

主进程启动时先开库再注册通道。开库失败（比如 schema.sql 找不到）时：

* 应用**照常起窗口**（不让主人对着黑屏猜）；
* `DbContext = { ok: false, error }`，三条数据通道被调用时抛
  「数据库未就绪，无法查询：<原因>」，渲染层能拿到可读原因；
* 详细原因同时写到主进程 stderr（`[data] 开库失败：...`）。
