# Changelog

## 0.1.3 - 2026-12-26

- 适配 DSH Desktop 0.16.0（内核 `@deepseek-ai/dsh` 0.3.0-rc.2）：移除 `dsh.client.inject` 中已不存在的 `@deepseek-ai/dsh-client-runtime`。
- 同步 `dsh-tool-web` 默认上限说明：`searchMaxResults` 10、`searchMaxQueries` 10。

## 0.1.2 - 2026-11-05

- `baseURL` 末尾的斜杠会被去掉，避免拼出 `.../v1/tools//search` 并收到 404。
- `contentGuard` 只把 AdGuard/微信等明确标记直接判错；`环境异常`、`人机验证` 等通用词
  只在短正文（<600 字）中判错，避免误杀正常长文。
- 纯数字或解码后仍是 ASCII 的站点名不再按 hex UTF-8 解码，保留原值。
- 配置页的 `count`、`timeoutMs`、`snippetMaxChars` 默认值提示改为 8、60000、1200。

## 0.1.1 - 2026-10-29

- `web_fetch` 失败时透传中转站的 HTTP 状态（404/504），不再一律报告 200。
- 新增 `contentGuard`：把 AdGuard/微信等拦截页、只有标点的短正文判为错误。
- 解码 hex 编码的 UTF-8 站点名（`e58589e6988ee7bd91` → `光明网`）。
- `count` 取配置值与调用方 `maxResults` 的较小值，避免向中转站多要结果。
- 504 网关超时不再重试。
- 默认值调整为 `count: 8`、`timeoutMs: 60000`、`snippetMaxChars: 1200`。

## 0.1.0 - 2026-10-29

- 首次实现：向 `ctx.web` 注册 `relay-search` / `relay-fetch`，让内置 `web_search` /
  `web_fetch` 直接调用中转站的 Search / Fetch API，不经过模型。
- 组合包补丁自动选择两个 provider，关闭组合包后恢复内置默认值。
- 插件管理页新增行配置，可编辑 `baseURL`、`apiKeyEnv`、`count`、`needContent`、
  `timeoutMs`、`snippetMaxChars` 和 `fetchEnabled`。
- 摘要按 `summary` → `snippet` → `content` 取值并截断；结果按 `rerank_score` 排序、
  按 URL 去重，站点名、权威度、相关度附在摘要末尾。
- 429 按 `Retry-After` 重试一次；5xx、超时和网络错误退避 500ms 重试一次；
  401、402、HTML 和无法解析的响应给出指向 key 或 baseURL 的文案。
