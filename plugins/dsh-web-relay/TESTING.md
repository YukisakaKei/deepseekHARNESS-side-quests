# dsh-web-relay 测试

## 自动检查

在仓库根目录执行：

```sh
npm test
npm run check
npm run check:public
```

`test/provider.test.js` 覆盖：字段映射、summary 优先级、截断、排序去重、hex 站名解码
（含数字站点名保留）、请求体、maxResults 上限、baseURL 归一化、401/402/429/5xx、
504 不重试、HTML、无效 JSON、缺 key、超时、取消、抓取状态透传、拦截页校验和配置校验。

## 手工验收

前置：DSH Desktop 已安装本插件，组合包已启用，行配置中的 `baseURL` 指向
`https://<中转站>/v1/tools`，`apiKeyEnv` 指向凭据库里的 key。

| # | 操作 | 期望 |
|---|---|---|
| 1 | 问 agent 一个当天的问题，触发 `web_search` | 返回 ≥3 条带可点击 URL 的结果，摘要含站点/权威度/相关度后缀 |
| 2 | 查 DSH 日志或中转站日志 | 只出现 `POST /v1/tools/search`，没有新的 `/messages` 调用 |
| 3 | `web_fetch` 国内站（如 `https://www.baidu.com`） | 返回 HTTP 200 和正文 |
| 4 | `web_fetch` 外网站（如 `https://github.com`） | 返回 HTTP 200；不再出现 `198.18.x.x` 被拦 |
| 5 | `web_fetch` 一个不存在的 URL | 显示 `HTTP 404`，正文带“页面不存在/反爬/类型不支持”的提示 |
| 6 | `web_fetch` B 站首页（反爬占位页） | 报“拦截或占位页”，不把占位内容当正文 |
| 7 | 搜索含中文站点的查询 | 摘要末尾的站点名是中文，不是 hex 字符串 |
| 8 | 把 `contentGuard` 关掉后再抓 B 站 | 返回 200 和占位内容（确认开关生效） |
| 9 | 搜索一个不存在的站点（如 `site:example.invalid test`） | 显示 `No results found.`，不报错 |
| 10 | 把 `apiKeyEnv` 改成一个不存在的凭据名，再搜索 | 报“未找到 <名字>”，且没有发出网络请求 |
| 11 | 把 `baseURL` 改成 `.../v1/tools/search`，再搜索 | 直接报 baseURL 路径错误；改回 `.../v1/tools` 后恢复 |
| 12 | 把凭据里的 key 改成乱码，再搜索 | 报 HTTP 401，文案提到 Bearer 鉴权；改回后恢复 |
| 13 | 连续搜索 20 次，再并发 5 次 | 全部返回，不挂死，无连接耗尽 |
| 14 | 断开网络后搜索 | 返回可读的连接失败文案，附端点 |
| 15 | 在行配置里填非法值（count=0、超时 100、baseURL 用 http 外网地址）保存 | 页面拒绝保存并给出对应提示 |
| 16 | 保存合法配置后重启 DSH | 值仍在；`web_search` 仍走中转站 |
| 17 | 关闭**组合包**（不是只关行），再搜索 | `web` 选择恢复内置默认；聊天不受影响 |
| 18 | 只关闭行、保留组合包 | 预期报 `WEB_PROVIDER_CONFIGURED_MISSING`；这是已记录的边界，重新启用行或关闭组合包即可 |

## 边界用例

- `count` 大于 `tool-web` 的 `searchMaxResults`（默认 10）时，模型只看到 10 条。
- `baseURL` 末尾带斜杠（`.../v1/tools/`）时按 `.../v1/tools` 处理，不拼出 `//search`。
- 正文较长（≥600 字）的正常文章即使包含“环境异常”也不判为占位页；短页面仍会触发通用标记。
- 结果缺 `snippet` 但有 `summary` 时，摘要来自 `summary`。
- 结果缺 `url` 时整条跳过，不影响其它结果。
- 同一 URL 出现多次时只保留一条，并用后续条目补齐缺失字段。
- 取消搜索（Esc 或超时）后不重试、不更新已卸载的界面。
- `fetchEnabled=false` 时 `web_fetch` 报 provider 不可用，`web_search` 不受影响。
