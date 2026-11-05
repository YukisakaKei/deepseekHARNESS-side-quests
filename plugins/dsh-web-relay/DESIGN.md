# dsh-web-relay 设计

## 目标

让宿主内置的 `web_search` / `web_fetch` 在中转站环境下可用，并且搜索不经过模型、不额外消耗 token。

## 组成

| 部分 | 职责 |
|---|---|
| `lib/provider.js` | 直接调用 Search / Fetch API，做字段映射、排序去重、重试和错误翻译 |
| `lib/index.js` | 定义 Config，把 `relay-search` / `relay-fetch` 注册进 `ctx.web` |
| `cordis.patch.yml` | 插入本插件的行，并把 `web.searchProvider` / `web.fetchProvider` 指向两个 provider |
| `lib/client.js` | 在插件管理页注册 `plugins.row.config`，编辑本行的配置 |

## 为什么用 provider，而不是自定义工具

自定义工具会替换宿主的 `web_search` / `web_fetch`，还要自己维护工具 schema 和系统提示词。
provider 复用宿主的工具、结果格式、超时和取消逻辑，只负责“怎么拿到结果”。
这样模型看到的工具名、参数和结果格式与内置实现一致，升级时也只需要跟随 provider 接口。

## 为什么用组合包补丁选择 provider

`ctx.web` 按配置的 provider id 选择后端；没有 id 时，多个可用 provider 会报
`WEB_PROVIDER_AMBIGUOUS`。本插件不能假设用户愿意改 profile 的 `web` 行，因此把选择写进
自己的组合包补丁：安装后自动选中，卸载或关闭组合包时补丁层消失，内置默认值恢复。

代价是：只关闭本插件的**行**而保留组合包时，`web` 仍然指向未注册的 provider。
README 要求停用整个组合包；这是补丁层做不到按行联动的结果。

内置的 **网页搜索** 设置页写入同一个 `web` 命名空间，profile 层优先级高于组合包层。
启用本插件期间隐藏该页，避免一次保存把选择改回内置 provider；关闭组合包后页面恢复。

## 为什么 baseURL 放在行配置

中转站地址不适合写死进公开仓库，也不适合假设与聊天模型端点相同。
行配置通过插件管理页编辑，写入当前 profile 的插件行；它只覆盖本插件自己的行，
不碰内置 `web-search-deepseek` / `web-deepseek-api` 的字段，DSH 升级时也不会因为
上游行改名而失效。

## 结果映射

宿主 `WebSource` 只有 `url`、`title`、`snippet`、`publishedAt` 四个字段。
Search API 还返回 `site_name`、`authority`、`rerank_score`、`summary`，因此：

- 摘要按 `summary` → `snippet` → `content` 取值，截断到 `snippetMaxChars`；
- 站点名、权威度、相关度拼成一段后缀，附在摘要末尾；hex 编码的 UTF-8 站点名先解码，
  解码结果为纯 ASCII 时保留原值，避免数字站点名被误当编码；
- 结果按 `rerank_score` 降序，URL 去重；重复 URL 用后出现的字段补齐缺失项；
- `truncated` 始终为 `false`，由宿主的 seam 在 `maxResults` 处截断并标记；
- 请求的 `count` 取配置值与 `maxResults` 的较小值，避免向中转站多要结果。

## 抓取状态与内容校验

`web_fetch` 的契约是“非 2xx 是结果，不是错误”。中转站对真实失败返回 404/504，因此
provider 捕获带 `status` 的 `RelayError` 后返回 `{ statusCode }`，而不是一律报 200：

- 成功抓取报告 200（中转站只返回正文，不返回目标页自身状态）；
- 404 可能表示目标不存在、被反爬拒绝，或中转站不支持二进制目标；
- 504 是网关超时，不重试，直接作为结果返回。

中转站也可能用 200 返回反爬占位页（如 AdGuard 提示、微信空壳页）。`contentGuard`
把 AdGuard/微信等明确标记直接判错；“环境异常”“人机验证”等通用词只在短正文中判错，
正文过短且几乎没有有效字符时也判错；它是启发式校验，可通过配置关闭。

## 错误与重试

`RelayError` 带 `code`、`status`、`retryable`、`retryAfterMs`。只有 429、5xx（504 除外）、
网络错误和超时会重试一次：

- 429 读取 `Retry-After`（秒或 HTTP 日期），上限 10 秒；
- 504 是网关超时，不重试，直接作为 `web_fetch` 的结果返回；
- 其余可重试错误固定等待 500ms；
- 401、402、其它 4xx、HTML、无法解析的 JSON 不重试，直接给出指向 key 或 baseURL 的文案；
- 带 `status` 的错误在 `web_fetch` 里转成 `{ statusCode }` 结果，在 `web_search` 里仍然抛错。

请求只在 provider 内部发起，不经过 `/messages`；日志只记端点、query、结果数和耗时，不记 header。

## 安全边界

- key 只从 `ctx.credentials` 或启动环境读取，不写进配置、不落日志。
- 只接受 `https://`，或本地调试用的 `http://127.0.0.1` / `http://localhost`。
- 不把 query 和结果发往 `baseURL` 以外的地址。
- `baseURL` 末尾斜杠会被去掉；带 `/search`、`/fetch`、`/messages` 后缀时直接报错，
  避免拼出错误路径。

## 不做什么

- 不解析本地 HTML，不做 HTML→Markdown。
- 不提取 PDF。
- 不实现搜索语法，`site:`、`after:` 等原样透传。
- 不接管聊天模型，不改变系统提示词。
