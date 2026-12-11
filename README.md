# 用量速览（magpie-usage-glance）

Magpie 页面插件：把本机 Magpie 网关的用量数据整理成一张可读的仪表盘。零运行时依赖，页面是经典脚本 + 手写 SVG，不需要构建。

## 功能

- **总览**：Token、请求、费用、缓存命中率、输出速度五张 KPI 卡；主走势图支持 Token / 费用 / 请求 / 速度 / 首字耗时 / 流量六个指标，以及趋势线、堆叠柱两种形态。
- **拆分**：按模型、模型 · 供应商、供应商、Agent 拆分；右侧列表可高亮图表序列，也可一键把该条目带进全局筛选。
- **洞察**：调用来源（经 Magpie / 本地会话直连 / 上报）、上行流量构成（图片 / 工具定义 / 系统提示 / 对话正文）、速度分布直方图与极速榜。
- **排行与测速**：模型、模型 · 供应商、供应商、Agent 四个维度的可排序表格，以及 `speeds` / `provider_speeds` 两份测速榜。
- **请求明细**：服务端分页（每页 50 条），状态、Agent、模型、供应商、Token、费用、首字与耗时；点击行打开完整详情弹窗，可复制会话 ID。
- **全局筛选**：电脑、Agent、用途、供应商、模型、账号、失败 / 重试后成功、全文搜索；筛选会同时作用于三个视图。
- **体验**：浅色 / 深色主题、CSV 导出、刷新时间、离线错误条、骨架屏、响应式布局（窄至 640px）。

## 安装

直接从 GitHub 安装：

```bash
magpie plugin add github:daihy8759/magpie-usage-glance
```

或从本地目录安装：

```bash
magpie plugin add ./magpie-usage-glance
```

插件默认在 `127.0.0.1:3492` 启动本地数据服务；如果端口被占用，会自动等待宿主释放。也可以在 Magpie 插件设置里改 `port`。

## 本地预览

```bash
npm run serve
```

然后打开：

```text
http://127.0.0.1:3492/page/index.html?service=1
```

服务会自动读取 Magpie 的 `settings.json` 定位网关端口。需要覆盖时：

```bash
MAGPIE_GATEWAY_URL=http://127.0.0.1:3425 npm run serve
```

## 数据来源

数据来自 Magpie 本地网关（默认 `http://127.0.0.1:3425`）：

- `GET /api/hello`：健康检查与版本。
- `GET /v1/magpie/usage/requests`：与 Magpie「用量 - 请求」页一致的数据源。
- `GET /v1/magpie/quotas`：可选的补充数据；当前页面不依赖它，不可用时自动忽略。

网关端口解析顺序：

1. `MAGPIE_GATEWAY_URL` 环境变量（开发 / 测试覆盖）。
2. 插件 `options.gatewayPort`（大于 0 时）。
3. `<configDir>/settings.json` 里的 `"port"`。
4. 默认 `3425`。

其中 `<configDir>` 为 `input.directory || $XDG_CONFIG_HOME/magpie || ~/.config/magpie`。

### 关键口径

- **Token 总量**：`input + output + cache_read + cache_write`（`reasoning` 已含在 `output` 中，不重复累加）；如果数据项直接带 `tokens`，优先使用它。
- **缓存命中率**：`cache_read / (input + cache_read + cache_write)`。
- **成功率**：`calls > 0 ? max(0, calls - errors) / calls : null`。
- **平均首字**：`timed > 0 ? (ttft_ms / timed) / 1000 : null`，单位秒。
- **速度分位**：`rates.s` 的 bin `k` 映射到 `1.02 ** (k - 400 + 0.5)`。P50 / P90 按累计计数找到第一个 `>= total * p` 的 bin；没有 `rates.s` 时回退到 `decode_out / (decode_ms / 1000)`。
- **速度下限**：`rates.f` 使用同一公式；没有时回退到 `floor_out / (floor_ms / 1000)`。
- **费用 / 1M tok**：`cost / (Token 总量 / 1e6)`。

> `series[].by.<dimension>` 的桶统计在不同 Magpie 版本里可能是 `tokens` / `tps`，也可能是 `input` / `output` 等明细字段；页面会防御性兼容，不假设字段一定存在。

## 本地服务 API

| 路由 | 说明 |
| --- | --- |
| `GET /` | 302 到 `page/index.html?service=1` |
| `GET /page/*` | 从 `page/` 提供静态文件，带路径穿越保护 |
| `GET /health`、`GET /api/health` | `{ ok, gatewayUrl, gatewayOk, gatewayVersion, port }` |
| `GET /api/usage` | 转发允许的查询参数到网关用量接口 |
| `GET /api/export.csv` | 按当前筛选分页抓取最多 5000 行，输出 RFC 4180 UTF-8 BOM CSV |

`/api/usage` 只转发：

`period`, `computer`, `agent`, `purpose`, `provider`, `model`, `account`, `failed`, `retried`, `q`, `limit`, `offset`

CSV 文件名固定为 `magpie-usage-<period>.csv`，例如 `magpie-usage-today.csv`。

## 架构

```text
package.json          Magpie 清单、服务端口、图标、脚本
server/index.mjs      本地数据服务、网关探测、CSV 导出、绑定重试
page/index.html       页面壳：顶栏、筛选栏、三个视图、弹窗、Toast
page/style.css        浅色 / 深色设计 token、仪表盘布局、响应式
page/format.js        数字 / 费用 / 字节 / 速度分位 / CSV 纯函数
page/charts.js        走势图、速度直方图、分段条 SVG / HTML 渲染
page/app.js           沙盒跳转、取数竞态保护、筛选、渲染、交互
test/format.test.mjs  格式化与分位公式测试
test/server.test.mjs  服务、代理、CSV、安全边界测试
```

### 沙盒与服务模式

Magpie 插件 iframe 的 CSP 是 `connect-src 'none'`，页面不能直接请求本地网关。`page/app.js` 在插件 iframe 中会：

1. 等待 `magpie.ready`（1.5 秒超时）与 `magpie.options.get()`（800ms 超时）。
2. 通过 `location.replace()` 跳到 `magpie.service` 的 `page/index.html?service=1&theme=...`。
3. 在服务同源页面里请求 `/api/*`。

如果宿主没有 `magpie.service` 但提供 `magpie.read`，页面会退回 `magpie.read('usage:summary', { period })` 的只读模式；两者都不可用时显示连接 / 重试空状态。

## 测试

```bash
npm test
```

测试覆盖：

- 中文数字、费用、百分比、字节、时长、TTFT。
- `1.02 ** (k - 400 + 0.5)` 分位公式、P50 / P90、decode / floor 回退。
- Token、缓存命中、成功率、费用 / 1M、流量构成。
- 网关端口解析、Host / Origin 校验、查询参数白名单。
- `/api/health`、`/api/usage` 代理、静态文件、路径穿越、CSV BOM / 分页 / RFC 4180 转义。
- `listenWithRetry` 等待端口释放。

## 隐私与边界

- 页面只访问本机回环地址；服务拒绝非 loopback `Host` 和非 loopback / `null` / `wails:` / `tauri:` `Origin`。
- 不读取、不上传任何 API Key；所有数据来自 Magpie 本地网关。
- 请求日志默认展示最近 50 条；CSV 导出最多 5000 行，避免一次拉爆本地服务。

## License

MIT
