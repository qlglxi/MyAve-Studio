# src/main/gateway —— 网关层（Gateway）

**对外部服务的唯一出口。** 2026-10-13 落地，同日复核后加固（实现 + 自检 27 条）。

## 职责

* 所有对外请求（模型 API、ComfyUI 等）都必须经过本层：统一超时、重试、错误归一、脱敏日志。
* 密钥只在主进程内取用（P1-T06 的 DPAPI 存取），**明文永不进渲染层**；
  渲染层最多只能拿到 `hasKey` 这种布尔信息。

## 硬性禁止

* 不碰 UI（不许 import renderer 的任何东西，不许弹窗）。
* 不落库：需要持久化的东西交回 main 让它走 data 层。
* 不许把密钥写进日志、不许写进任何渲染层可见的响应。
* **不许 import electron**（自检里逐文件钉住这条；网关要能脱离 electron 单独跑）。

## 文件与产出

| 文件 | 作用 |
|---|---|
| `types.ts` | `GatewayError`（分类 + 可重试标记）、`GatewayResult`、`GatewayMeta` |
| `redact.ts` | 脱敏：密钥从任何日志 / 错误文案里抹成 `***`；密钥类请求头整条替换 |
| `http.ts` | **唯一出网口**：`requestWithPolicy()` = 独立生效的超时（`Promise.race` + AbortController 清理）+ 重试（默认 1+2 次，指数退避）+ 状态码分类 + 脱敏日志；策略参数（超时 / 次数）非法一律 `config` 错且**一个请求都不发**；传输层是注入接口 |
| `chat.ts` | OpenAI 兼容聊天适配器：`complete()` / `listModels()`；没配 Key 时**不发请求**直接返回 `config` 分类；**付费 POST（`/chat/completions`）强制只发一次**（超时 / 网络错 / 5xx 都不重试，避免重复计费），GET 的 `/models` 仍按策略重试；返回内容里出现当前密钥也会被抹掉 |
| `comfyui.ts` | `probeComfyUi()`：四状态 `ready / not-running / not-installed / error`，默认 3s 超时**且不重试**（不拖慢启动） |
| `usage.ts` | 用量累计：按配置分组 + `estimated` 标记（估算不许伪装成精确） |
| `index.ts` | 出口：`createGatewayRuntime()`（**启动时不出网、不取密钥**，只报能力） |

## 错误分类（决定"要不要重试"和"给主人看什么话"）

| 分类 | 触发 | 可重试 |
|---|---|---|
| `config` | 没配 Base URL / API Key | ✗（该引导去配置） |
| `auth` | 401 / 403 | ✗ |
| `network` | 连不上（ECONNREFUSED、DNS、断网） | ✓ |
| `timeout` | 超时（默认 15s） | ✓ |
| `rate-limit` | 429 | ✓ |
| `server` | 5xx | ✓ |
| `protocol` | 4xx（除上列）/ 返回体不是预期形状 | ✗ |
| `canceled` | 主动取消 | ✗ |

界面文案由 `describeKind()` 统一给，**不许出现「出错了」这种笼统文案**（P2-T12 forbidden）。

## 怎么验

```powershell
$npm = 'D:\toolchain\node\npm.cmd'          # 盘符会变，按本机实际盘符取
cd <工作区>\apps\desktop
& $npm test                  # 全部单元自检（网关 27 条 + 路径解析 9 条 + 主题 4 条 + 密钥 9 条）
& $npm run test:gateway      # 只跑网关那一份
```

自检**不出网**：所有 HTTP 都走注入的假 transport。
跑法见 `scripts/run-tests.cjs`（esbuild 打进 `out/tests/`，用普通 node 跑，不需要 electron ABI）。

## 今天的状态

实现完成 + 自检 27/27 通过；主进程启动时打印 `GATEWAY_READY {"chat":"unconfigured","comfyui":"unprobed"}`。
**还没接 IPC**：聊天 / 连通性 / ComfyUI 检测的界面入口分别归 P4-T02、P2-T12、P5-T01，
那几条落地时通过 preload 白名单暴露语义化方法，绝不暴露"任意 URL 请求"。
**还没接持久化**：用量目前只在内存里累计（`usage.ts` 的累计聚合不会因淘汰明细而变小）；
落库是 P2-T14 的活。密钥已由 `data/secrets.ts` + `security/encryption.ts` 提供（真机探针 `npm run probe:secrets`），
但还没接进设置页（P2-T10/T11）。
