# dsh-web-relay

把 DSH 内置的 `web_search` 与 `web_fetch` 接到中转站的 Search / Fetch API。
搜索和抓取都是普通 HTTP 请求，不经过模型，不额外消耗 token。

本插件是 [dsh-plugin](../../README.md) 仓库的一部分，以 MIT 许可证发布，通过本地路径安装。
文中的仓库内文档链接只在仓库中有效。

## 为什么需要它

内置 `@deepseek-ai/dsh-web-search-deepseek` 通过 `/messages` 的服务端搜索工具取结果。
如果中转站把 Anthropic 协议转成 OpenAI chat，工具结果块会被丢弃，搜索就无法返回结果。
本插件改为直接调用 `POST {baseURL}/search`，把 `results[]` 映射成宿主 `web_search` 的 sources。

## 行为

- 向 `ctx.web` 注册 `relay-search` 与 `relay-fetch` 两个 provider；本包的组合包补丁把
  `web.searchProvider` / `web.fetchProvider` 指向它们。
- `web_search`：`POST {baseURL}/search`，`Authorization: Bearer`，body
  `{ query, count, need_content }`；不调用任何模型。`count` 取配置值与调用方
  `maxResults` 的较小值。
- `web_fetch`：`POST {baseURL}/fetch`，把返回的 `content` 作为文本正文。失败时透传
  中转站的 HTTP 状态（常见 404/504），成功时报告 200。
- `web_fetch` 默认校验拦截页：命中 AdGuard/微信等明确标记，或短正文里出现“环境异常”等
  通用标记，或正文过短、只有标点时，返回错误而不是把占位内容当成正文；可用
  `contentGuard` 关闭。
- 结果字段：标题、URL、摘要、发布时间。摘要优先取 `summary`，其次 `snippet`，再退到
  `content`，并按 `snippetMaxChars` 截断。
- 站点名、权威度、相关度分数附在摘要末尾；hex 编码的 UTF-8 站点名会先解码。
  宿主 `WebSource` 只有四个字段，无法单独承载它们。
- 按 `rerank_score` 降序；同一 URL 去重，重复项用于补齐缺失的标题、摘要或日期。
- `results` 为空数组返回空列表，不算错误；单条结果缺字段时跳过或补空串，不让整次搜索失败。

### 错误处理

| 情况 | 行为 |
|---|---|
| 凭据里取不到 `apiKeyEnv` | 报未找到该凭据，不发起请求 |
| 401 | 报 key 无效，或该 key 不适用于此端点（要求 Bearer） |
| 402 | 报账号余额不足 |
| 429 | 按 `Retry-After` 等待后重试一次，仍失败则报限速 |
| 5xx / 超时 / 连接失败 | 500ms 后重试一次，仍失败则报网络错误并附端点 |
| 返回 HTML 或无法解析的 JSON | 提示 baseURL 应写到 `.../v1/tools` |
| 空结果 | 返回空列表 |

## 配置

在 **插件 → dsh-web-relay → 行 → 配置** 中编辑。值写入当前 profile 的插件行配置，
只影响本插件，不修改内置搜索行。

| 配置 | 默认值 | 说明 |
|---|---|---|
| `baseURL` | `https://api.deepseek.com/v1/tools` | 写到 `/v1/tools`，本插件自己拼 `/search`、`/fetch` |
| `apiKeyEnv` | `DEEPSEEK_API_KEY` | 从 DSH 凭据或启动环境读取的凭据名 |
| `count` | 8 | 每次搜索请求的结果数，1–50 |
| `needContent` | false | 是否请求网页正文 |
| `timeoutMs` | 60000 | 单次请求超时 |
| `snippetMaxChars` | 1200 | 单条摘要截断长度 |
| `fetchEnabled` | true | 是否启用中转站抓取 |
| `contentGuard` | true | 是否把拦截页、占位页、过短正文判为错误 |

中转站的 `summary` 通常有 500–1500 字，`count` 也受宿主 `searchMaxResults`（默认 10）限制；
默认值已按这两点取值。`needContent` 只影响搜索接口是否返回正文，摘要仍按
`summary` → `snippet` → `content` 取值，一般不需要开启。

`baseURL` 只写到路径前缀，末尾斜杠会被去掉，不要带 `/search`、`/fetch` 或 `/messages`。

启用期间会隐藏内置的 **插件 → 网页搜索** 设置页；关闭本插件组合包后恢复。
该页写入同一个 `web` 命名空间，会覆盖本插件的 provider 选择。

## 已知限制

- 宿主 `web_search` 的入参是 `queries` 数组（1–10 条），不是单个字符串。
- 结果上限由 `dsh-tool-web` 的 `searchMaxResults` 决定（默认 10），本插件的 `count`
  只能小于或等于这个上限。
- 站点名、权威度、相关度分数不是独立字段，只能拼进摘要文本；hex 编码的站点名会先解码。
- `web_fetch` 成功时报告 HTTP 200（中转站只返回正文，不返回目标页自身状态）；失败时透传
  中转站的 404/504。404 可能表示目标不存在、被目标站点反爬拒绝，或中转站不支持该类型。
- 中转站 fetch 只接受可转为文本的网页；PDF、图片等二进制目标返回 404，插件不另开本地
  抓取通道。
- `contentGuard` 是启发式校验：明确标记直接判错，通用词只在短正文中判错；极短的正常
  页面仍可能被误判，可关闭。
- 需要执行 JavaScript 的单页应用、数据中心 IP 限制由目标站点决定；插件只能把拦截页判为
  错误，不能绕过。境外站点是否可达取决于中转站出口。
- 不解析本地 HTML，不实现搜索语法，只原样透传 query。
- 停用或卸载时请关闭**组合包**，不要只关闭行：组合包补丁中的 `web` 选择必须与
  provider 一起消失，否则 `web_search` 会报 `WEB_PROVIDER_CONFIGURED_MISSING`。

## 宿主兼容

- 目标宿主：DSH Desktop 0.16.0 代次，内核 `@deepseek-ai/dsh` 0.3.0-rc.2，profile `web`。
- 核对日期：2026-12-26；已在 0.16.0 的 `web` profile 验证 provider 注册、行配置读写与 search/fetch 集成。
- 依赖的内置契约：
  - `ctx.web.registerSearchProvider` / `registerFetchProvider` 与 provider 的
    `id` / `available()` / `search()` / `fetch()`；
  - `ctx.credentials.resolve`；
  - 插件管理页的 `plugins.row.config` slot 与 `form.state` / `form.mutate`；
  - 组合包补丁可按 id 覆盖 `web` 行。
- 其它版本未逐一验证；升级 DSH 后按
  [docs/development.md](../../docs/development.md) 的兼容检查清单复核。

## 安装

安装、卸载与生效条件见 [docs/local-install.md](../../docs/local-install.md)。

安装后：

1. 在插件页启用 `dsh-web-relay` 组合包。
2. 打开该组合包的行配置，把 `baseURL` 指向中转站的 `.../v1/tools`，保存。
3. 让 agent 调用 `web_search` 或 `web_fetch` 验证。

## 开发与测试

- 自动测试与校验命令：[docs/testing.md](../../docs/testing.md)
- 本插件手工验收与边界用例：[TESTING.md](TESTING.md)
- 接口与包契约：[docs/development.md](../../docs/development.md)

## 排查

| 现象 | 检查方向 |
|---|---|
| `WEB_PROVIDER_CONFIGURED_MISSING` | 是否只关闭了行而不是组合包；重启 DSH 让组合包补丁重新应用 |
| `WEB_PROVIDER_CONFIGURED_UNAVAILABLE` | `baseURL` / `count` 是否有效；`web_fetch` 是否被 `fetchEnabled` 关闭 |
| HTTP 401 | `apiKeyEnv` 指向的 key 是否正确，端点是否要求 Bearer |
| 返回 HTML 或 404 | `baseURL` 是否误写成 `.../tools/search` 或 `.../messages` |
| `web_fetch` 显示 `HTTP 404` | 中转站没能抓到目标：页面不存在、被反爬拒绝，或目标是 PDF/图片/动态页 |
| `web_fetch` 显示 `HTTP 504` | 目标页响应超时；中转站自身的超时，重试通常无帮助 |
| 报“拦截或占位页” | 目标返回了反爬/占位内容；换来源。确认是误判时可关闭 `contentGuard` |
| 站点名仍是乱码 | 中转站返回了非 hex 的编码；把该次返回的 `site_name` 原值反馈给插件维护者 |
| `web_fetch` 仍被 198.18.x.x 拦截 | `web.fetchProvider` 是否仍为 `http`，组合包是否实际启用 |
| 空结果 | 换一个更常见的查询；空数组是正常结果 |

## 许可证

MIT。本插件为非官方个人插件，与 DeepSeek / DataElement 无关。
