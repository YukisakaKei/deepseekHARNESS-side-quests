# DSH 插件开发指南

本文记录本仓库实际使用的 DSH 插件接口与约定。接口是宿主提供的公开扩展点，
具体实现可能随 DSH 版本变化；各插件的目标宿主版本见其 README 的「宿主兼容」。

## 宿主版本

本指南只记录跨插件稳定的接口。每个插件实际适配的宿主版本记录在该插件 README 的
「宿主兼容」中；新增插件可以适配不同的宿主版本，不需要等待其它插件升级。
升级 DSH 后按文末的兼容检查清单逐个插件复核。

## 新建插件

从 `plugins/` 下最接近的现有插件复制一份目录，再按契约改名：

1. 目录名与 `package.json` 的 `name` 一致。
2. `cordis.patch.yml` 的 `id` / `name` 与 `lib/client.js` 的加载器 `id` 都改成包名。
3. 沿用预览渲染器时，`documentPreviews.register` 的 `id` 与正文 slot 的 `key` 按新插件改名；
   locale 命名空间始终按新插件改名。
4. 清掉原插件的 CHANGELOG 历史与插件专属文档，只保留当前状态。
5. 运行 `npm run check`、`npm test`、`npm run check:public`。

`react`、`@deepseek-ai/*` 与 `@deepseek-ai/schemastery` 由宿主提供，
不要写进 `dependencies`。

## 插件包契约

一个插件是一个独立 npm 包，至少包含：

```text
plugins/<package-name>/
├─ package.json
├─ cordis.patch.yml
├─ README.md
├─ DESIGN.md
├─ TESTING.md
├─ CHANGELOG.md
├─ lib/
│  ├─ index.js          # host 半
│  └─ client.js         # 浏览器半
└─ test/
```

`package.json` 的关键字段：

```jsonc
{
  "name": "dsh-example",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "main": "lib/index.js",
  "exports": {
    ".": "./lib/index.js",
    "./client": "./lib/client.js",
    "./package.json": "./package.json"
  },
  "files": [
    "lib",
    "cordis.patch.yml",
    "README.md",
    "CHANGELOG.md"
  ],
  "dsh": {
    "bundle": { "patch": "./cordis.patch.yml" },
    "client": {
      "platform": "web",
      "inject": [
        "@deepseek-ai/dsh-client-runtime",
        "@deepseek-ai/dsh-client-locale",
        "@deepseek-ai/dsh-client-ui-slots",
        "@deepseek-ai/dsh-client-ui-primitives",
        "@deepseek-ai/dsh-client-ui-sidebar-documentpreview"
      ]
    }
  },
  "engines": { "node": ">=22" }
}
```

- `private: true`：本仓库不发布 npm，防止误执行 `npm publish`；本地路径安装不受影响。
- `dsh.bundle.patch`：安装时 CLI 把包加入 `dsh.profile.bundles`；启动时加载器应用该
  patch 的 `insert` 行。
- `dsh.client.platform: "web"` + `exports["./client"]`：宿主发现并下发浏览器半。
- `dsh.client.inject` 是**包级**加载顺序声明，不是服务级依赖。
- 平台包必须由宿主提供，不能打包进插件，否则会出现重复实例。
- `DESIGN.md` / `TESTING.md` 是仓库文档，不加入 `files`。

`cordis.patch.yml`：

```yaml
- insert:
    - id: dsh-example
      name: dsh-example
```

不要在 profile 的 patch 里再手动 mount 同一插件，否则会双挂载。

## Host 半

host 半永不抛错。不需要宿主逻辑时保留空实现：

```js
export const name = 'dsh-example'
export const inject = []
export function apply(ctx) {}
```

宿主会按插件导出的 `Config` 校验并下发本插件的行配置：

```js
import z from '@deepseek-ai/schemastery'

export const Config = z.object({
  baseURL: z.string().default('https://example.com')
})

export function apply(ctx, config) {
  const baseURL = config.baseURL.get()
}
```

`Config` 来自宿主随附的 `@deepseek-ai/schemastery`，不写入 `dependencies`。
字段用 `.get()` 读取当前值；配置只覆盖本插件自己的行。

DSH 启动是全有全无的：任一插件抛错都可能让整个宿主起不来。需要输出宿主能力时，
在 `apply` 里通过 `ctx.effect` 注册，不要直接修改其它插件或服务的内部状态：

```js
export const inject = ['web']

export function apply(ctx) {
  ctx.effect(function* () {
    const dispose = ctx.web.registerSearchProvider(provider)
    yield () => dispose()
  }, 'dsh-example: provider')
}
```

`ctx.web` 的 provider 接口：

| 成员 | 说明 |
|---|---|
| `id` | 注册键；同一能力内不可重复 |
| `available()` | 同步的本地检查，不能发起网络请求 |
| `search({ query, maxResults }, signal)` | 返回 `{ sources, truncated }`；`sources` 每项含 `url`、可选的 `title` / `snippet` / `publishedAt` |
| `fetch({ url }, signal)` | 返回 `{ url, statusCode, body: { kind: 'text', content }, truncated }` |

搜索或抓取走哪个 provider 由 `web.searchProvider` / `web.fetchProvider` 决定；
插件可以用自己的组合包补丁声明这两个值，卸载时补丁层消失、恢复内置默认值。
provider 内部的凭证解析、重试、超时和取消都由插件自己负责，宿主只负责选择、
转发取消信号并在 `maxResults` 处截断结果。凭据通过
`ctx.get('credentials').resolve(name)` 读取，返回 `{ value }`；密钥只从 DSH 凭据或
启动环境解析，不要写进本插件的行配置或仓库。

## 浏览器半

浏览器半不是普通 ESM，而是注册到宿主的模块加载器：

```js
window.__ModuleLoader__.load({
  id: 'dsh-example',
  factory: (require) => {
    const React = require('react')

    let primitives = null
    try {
      primitives = require('@deepseek-ai/dsh-client-ui-primitives')
    } catch {
      primitives = null
    }

    function apply(ctx) {
      // 注册逻辑
    }

    return {
      name: 'dsh-example',
      inject: ['slots', 'locale', 'remote', 'remote.workspaceFiles', 'documentPreviews'],
      apply
    }
  }
})
```

约定：

- `id` 与包名一致。
- `require` 由宿主提供，只能解析 `react` 和宿主已加载的平台包，不是 Node 的 `require`。
- 平台包取不到时不要抛错；打印 warn 并跳过注册。
- 所有注册都放进 `ctx.effect(() => ...)`，卸载时自动回收。

## 服务注入

`apply(ctx)` 需要的服务：

| 服务 | 用途 | 必要性 |
|---|---|---|
| `slots` | 注册 UI 入口与正文组件 | 必需 |
| `documentPreviews` | 注册文件预览渲染器 | 预览类插件必需 |
| `remote.workspaceFiles` | 读取文件字节或文本页 | 复制/自读时需要 |
| `layout` | 打开全局面板（`ctx.layout.selectPanel`） | 面板类插件需要 |
| `locale` | 中英文案 | 建议 |

读取服务时优先 `ctx.get(name)`，失败再退回 `ctx[name]`，并在缺失时打印一条
`[plugin-name] required services unavailable` 警告后直接返回。不要因为服务缺失而抛错。

## 注册文档预览渲染器

```js
ctx.effect(() =>
  ctx.documentPreviews.register({
    id: 'dsh-example/preview',   // 全局唯一
    extensions: ['tcl'],         // 只认领自己的后缀
    priority: 'extension',       // 第三方实现优先于内置兜底
    title: () => t('title'),     // 渲染器下拉名称
    loading: 'text-pages',       // 分页读取
    wrap: true                   // 参与换行开关
  })
)
```

排序规则：`priority: 'builtin'` 为 rank 0，其它为 rank 1；同 rank 下按后缀匹配长度、
再按注册顺序排序。第三方使用 `extension` 即可排在纯文本兜底之前。不要认领宽泛后缀，
避免抢走其它文件的预览。

## 注册正文 slot

```js
ctx.effect(() =>
  ctx.slots.inject('sidebar.right.tab.document', () =>
    ctx.slots.register(
      {
        name: 'sidebar.right.tab.document',
        key: 'dsh-example/preview',  // 必须等于 definition.id
        locale: 'dshExample'         // 决定 props.t 的字典
      },
      Body
    )
  )
)
```

正文组件常用 props：

| prop | 说明 |
|---|---|
| `resourceAddress` | `dsh-resource://file/session/<sessionId>/<编码路径>` |
| `content` | 已加载内容；`text-pages` 模式下为 `{ kind: 'text', text, pages, eof }` |
| `wrap` | 当前换行开关状态 |
| `scrollportRef` | 必须挂到真正滚动的元素上 |
| `t` | 绑定到注册时 `locale` 的翻译函数 |
| `useTabInfo` | 可选 hook，用于拿 tab 生命周期与取消信号 |

## 注册全局面板

全局面板不依赖会话。向侧栏注册入口，并向 root 作用域的 `main` keyed slot
注册同 id 的页面：

```js
const PANEL_ID = 'dsh-example'

ctx.effect(() =>
  ctx.slots.inject('sidebar.panellist', () =>
    ctx.slots.register({
      name: 'sidebar.panellist',
      id: PANEL_ID,
      order: 20,
      locale: 'dshExample',
      label: () => t('panel')
    }, PanelIcon)
  )
)

ctx.effect(() =>
  ctx.slots.inject('main', () =>
    ctx.slots.register({ name: 'main', key: PANEL_ID, locale: 'dshExample' }, PanelPage)
  )
)
```

入口的 `id` 与 `main` 的 `key` 必须一致。`ctx.layout.selectPanel(PANEL_ID)`
可在代码里打开该面板；选择不存在的 key 会抛错。

## 插件行配置

插件管理页允许插件为自己的行注册配置表单。向 `plugins.row.config` 注册，
`key` 用插件管理页里的行键；组合包与行同名时就是 `<包名>#<包名>`：

```js
ctx.effect(() =>
  slots.inject('plugins.row.config', () =>
    slots.register(
      { name: 'plugins.row.config', key: 'dsh-example#dsh-example', locale: 'dshExample' },
      (props) =>
        props.view === 'summary'
          ? t('summary')
          : React.createElement(ConfigPage, { ...props, t: props.t ?? t })
    )
  )
)
```

正文组件收到的 props：

| prop | 说明 |
|---|---|
| `view` | `'summary'` 时只返回一行摘要，其它值渲染完整表单 |
| `form.state` | `{ value, revision, status }`；`status` 为 `'loading'` / `'unavailable'` 时先显示提示 |
| `form.mutate(ops, revision)` | 提交 `{ op: 'set', path: [key], value }`，返回是否保存成功 |
| `t` | 绑定到注册时 `locale` 的翻译函数 |

保存时带上读取到的 `revision`；修订号不一致说明配置已被其它入口改过，重新读取再提交。
行配置只影响当前插件自己的行。

## 读取模式

| 模式 | 谁读取 | 正文收到的 `content` |
|---|---|---|
| `text-pages` | 内置共享分页读取器，随滚动加载 | `{ kind: 'text', text, pages, eof }` |
| `bytes-complete` | 内置，读完整字节 | `{ kind: 'bytes', data }` |
| `renderer` | 插件自己 | `{ kind: 'renderer', revision, loaded, failed, reload }` |

`text-pages` 的 `content.text` 只是**已加载部分**，不一定等于全文。需要精确全文时，
在点击时调用：

```js
ctx.remote.workspaceFiles.readBytes(sessionId, path, {}, signal)
```

然后解码 `result.value.data`。注意：

- `readBytes` 返回 `{ ok, value: { data }, error }`；
- 文件超过宿主上限时 `error.code` 为 `workspace-file/too-large`；
- 解码需处理 UTF-8 BOM、UTF-16 BOM；
- 检测到 NUL 字节时按二进制处理，不复制；
- 使用 tab 的取消信号，组件卸载后不要更新状态。

## 复制到剪贴板

优先 `navigator.clipboard.writeText`，失败时退回 `document.execCommand('copy')`。
读取或剪贴板失败都要给出可见提示并允许重试；具体文案由插件 README 定义。

## 桌面原生通知

Desktop 的 preload 会把 `window.Notification` 替换成走 IPC 的原生通知桥，
`Notification.permission` 为 `granted`。`new Notification(title, { body, silent: true })`
显示 Windows toast；点击时主进程恢复并聚焦窗口，页面收到的 `onclick` 可继续导航。
浏览器版仍是标准 Notification，需要用户授权。该桥不是公开插件 API，
升级 DSH 后需要复核。

## 生命周期与容错

- `apply`、模块顶层、组件渲染都不要抛错。
- 所有注册通过 `ctx.effect` 持有。
- 服务缺失时打印 warn 并跳过注册，宿主其它功能不受影响。
- 读取失败只更新组件状态，不抛出。
- 重复注册同一个 `definition.id` 会让宿主启动失败，务必保证 id 唯一。

## 共存

- 只认领自己的后缀，不改变其它后缀的预览行为。
- 插件禁用或卸载后，目标后缀应自动回到内置预览。
- 渲染器下拉中，本插件为首选，纯文本兜底仍可选。

## 版本兼容检查

升级 DSH 后按顺序检查：

1. 浏览器控制台是否有 `[plugin-name] required services unavailable`。
2. 渲染器下拉里是否仍出现插件标题。
3. `documentPreviews.register` 的字段、正文 props、slot 名是否变化。
4. `CodeBlock` 的 props 与样式上下文是否变化。
5. 大文件、分页加载、复制全文是否仍正常。
6. 插件的 `Config` 是否仍按 schema 下发，行配置页面能否读取与保存。

## 提交与公开范围

见 [AGENTS.md](../AGENTS.md) 的「公开仓库红线」。
