# 用量速览（magpie-usage-glance）

Magpie 页面插件，零运行时依赖。页面是**经典脚本**（不能用 ES module），服务是纯 Node.js / Bun ESM；没有构建步骤。

## Key Files

- `server/index.mjs` —— 本地数据服务：网关探测、`/api/usage` 代理、CSV 导出、静态页面、绑定重试。
- `page/app.js` —— 沙盒跳转、竞态安全的取数、筛选、KPI、图表、排行、请求表、详情弹窗、主题。
- `page/format.js` —— 纯函数：中文数字、费用、字节、时长、速度分位、缓存 / 成功率、CSV 转义。
- `page/charts.js` —— 手写 SVG：时间序列（趋势线 / 堆叠柱）、速度直方图、分段条。
- `page/index.html` —— 页面壳与静态控件；`_magpie/bridge.js` 由宿主注入。
- `page/style.css` —— 设计 token、浅色 / 深色、响应式；主题选择器是 `html[data-ug-theme="dark"]`。
- `test/format.test.mjs`、`test/server.test.mjs` —— 自动化测试。

## Commands

| 命令 | 作用 |
| --- | --- |
| `npm run serve` | 单独启动本地服务，浏览器预览 |
| `npm test` | 格式化 / 服务测试 + 三个页面脚本的 `node --check` |

## Red Lines & Gotchas

- **不要**在页面里用 `type="module"`、跨文件 import 或内联 `<script>`；只能加载 `format.js`、`charts.js`、`app.js` 这类经典脚本。
- **不要**从插件沙盒直接请求网关。Magpie 的页面 CSP 是 `connect-src 'none'`；必须先跳到 `magpie.service` 的 `page/index.html?service=1`，再从同源 `/api/*` 取数。
- 主题写到 `document.documentElement.dataset.ugTheme`，**不要**写 `data-theme`（那是 `_magpie/bridge.js` 的保留属性）。主题变化要重绘 SVG。
- `magpie.ready` 是 Promise；先 await，再读 `magpie.theme` / `magpie.options`。页面最多等 1.5 秒，避免宿主不回应时白屏。
- 持久化优先 `magpie.options.get/set`；`options.set` 每秒最多一次，所以保存必须 debounce ≥ 1100ms（当前 1200ms）。`localStorage` 只做浏览器预览兜底，且要 try/catch。
- 复制按钮必须保留 `navigator.clipboard.writeText` 失败后的 `document.execCommand('copy')` 回退。
- `server/index.mjs` 只允许导出 `default` 和 `_internal`。**不要**新增顶层 `export function`：Magpie 插件加载器会把每个导出函数都当插件调用。
- 端口默认 **3492**（避开兄弟插件的 3489 / 3490）。`listenWithRetry` 默认等 18 秒，处理宿主重启时的 `EADDRINUSE`。
- 服务只允许 loopback `Host`；`Origin` 只允许 loopback、`null`、`wails:`、`tauri:`。不要放宽。
- 服务模式返回 `page/index.html` 时要剥掉 `<script src="_magpie/bridge.js"></script>`，否则会 404。
- **速度分位公式是硬契约**：bin `k` → `1.02 ** (k - 400 + 0.5)`；P50 / P90 用累计计数找第一个 `>= total * p` 的 bin。没有 `rates.s` 时回退 `decode_out / (decode_ms / 1000)`；`rates.f` 对应 floor。
- 网关响应字段会变：`series[].by.<dim>` 里可能是 `tokens` / `tps`，也可能是 `input` / `output` / `cache_read` 等。所有渲染都要防御性处理缺失字段，不能假设一定有 `rates`、`floor_n`、`provider_speeds`。
- 账号 ID 可能含控制字符（如 `\x7f`）。展示前用 `sanitizeDisplay` 清理；只在 ID 有可打印内容或名称时放进筛选选项。
- CSV 必须是 UTF-8 BOM + RFC 4180 转义；导出最多 5000 行，服务端分页抓取。
- 请求竞态必须用 `AbortController` + 递增 sequence id；旧响应不能覆盖新筛选结果。
- 未获明确要求时，不要执行 `magpie plugin add`，不要发布 npm，不要改版本号，不要修改本目录之外的文件。

## Data Contract

主数据源：

```text
GET /v1/magpie/usage/requests
  period=today|7d|30d|all
  computer, agent, purpose, provider, model, account
  failed=1, retried=1, q, limit, offset
```

关键字段：

- 顶层：`calls`, `errors`, `retried`, `canceled`, `input`, `output`, `cache_read`, `cache_write`, `reasoning`, `cost`, `unpriced`, `credits`, `timed`, `ttft_ms`, `decode_ms`, `decode_out`, `floor_*`, `up_*`, `down_bytes`, `rates`.
- 渠道：`through` / `direct` / `reported`。
- 时间桶：`series[]`，桶内有 `by.model` / `by.modelAt` / `by.provider` / `by.agent` / `by.callerKey`。
- 汇总：`by.<dimension>[]`，每项含 `id`, `name`, `calls`, `cost`, `rates` 等。
- 字典：`computers`, `agents`, `providers`, `purposes`, `accounts`。
- 测速：`speeds`, `provider_speeds`。
- 请求行：`rows[]`，含 `t`, `agent`, `provider`, `model`, `served`, `in`, `out`, `cache_read`, `cache_write`, `reasoning`, `ms`, `ttft_ms`, `status`, `cost`, `session`, `ep` 等。

`/api/health` 返回 `{ ok, gatewayUrl, gatewayOk, gatewayVersion, port }`。`/api/export.csv` 返回带 BOM 的 CSV。
