/**
 * dsh-web-relay — browser half.
 *
 * Adds the row configuration page under the plugin manager. The host half owns
 * the search and fetch providers; this half only edits their endpoint, key
 * reference, and search limits.
 */
window.__ModuleLoader__.load({
  id: 'dsh-web-relay',
  factory: (require) => {
    const React = require('react')

    let primitives = null
    try {
      primitives = require('@deepseek-ai/dsh-client-ui-primitives')
    } catch (e) {
      primitives = null
    }

    const NS = 'dshWebRelay'
    const ROW_KEY = 'dsh-web-relay#dsh-web-relay'

    const zh = {
      summary: '中转站搜索与抓取',
      intro: '这些值保存在当前 profile 的插件行配置里，只影响本插件，不修改内置搜索行。',
      unavailable: '配置尚未就绪，请先启用插件。',
      loading: '正在读取配置…',
      baseURL: 'Search / Fetch API 基础地址',
      baseURLHint: '写到 .../v1/tools，不要带 /search、/fetch 或 /messages。',
      apiKeyEnv: '凭据名',
      apiKeyEnvHint: '从 DSH 凭据或启动环境读取的密钥名，默认 DEEPSEEK_API_KEY。',
      count: '每次搜索结果数',
      countHint: '1–50 的整数，默认 8。',
      timeoutMs: '请求超时（毫秒）',
      timeoutHint: '默认 60000。',
      snippetMaxChars: '摘要截断长度',
      snippetHint: '默认 1200 个字符。',
      needContent: '请求网页正文',
      fetchEnabled: '启用中转站抓取',
      contentGuard: '拦截页校验',
      save: '保存',
      reset: '还原',
      saved: '已保存',
      saveFailed: '保存失败，请查看 DSH 日志。',
      noChanges: '没有需要保存的改动。',
      invalidBaseURL: '基础地址必须是 https，或 http://127.0.0.1 / http://localhost。',
      invalidBaseURLPath: '基础地址不要带 /search、/fetch 或 /messages。',
      invalidKeyEnv: '凭据名只能包含字母、数字和下划线。',
      invalidCount: '结果数必须是 1–50 的整数。',
      invalidTimeout: '超时必须是 ≥1000 的整数。',
      invalidChars: '摘要长度必须是 ≥80 的整数。'
    }

    const en = {
      summary: 'Relay search and fetch',
      intro: 'These values live in the current profile row config and affect only this plugin.',
      unavailable: 'Configuration is not ready; enable the plugin first.',
      loading: 'Loading configuration…',
      baseURL: 'Search / Fetch API base URL',
      baseURLHint: 'Write it up to .../v1/tools; do not include /search, /fetch, or /messages.',
      apiKeyEnv: 'Credential name',
      apiKeyEnvHint: 'Key name resolved from DSH credentials or the launch environment; defaults to DEEPSEEK_API_KEY.',
      count: 'Results per search',
      countHint: 'An integer from 1 to 50; defaults to 8.',
      timeoutMs: 'Request timeout (ms)',
      timeoutHint: 'Defaults to 60000.',
      snippetMaxChars: 'Snippet limit',
      snippetHint: 'Characters per snippet; defaults to 1200.',
      needContent: 'Request page content',
      fetchEnabled: 'Enable relay fetch',
      contentGuard: 'Block-page check',
      save: 'Save',
      reset: 'Reset',
      saved: 'Saved',
      saveFailed: 'Save failed; check the DSH log.',
      noChanges: 'Nothing to save.',
      invalidBaseURL: 'The base URL must be https, or http://127.0.0.1 / http://localhost.',
      invalidBaseURLPath: 'The base URL must not end with /search, /fetch, or /messages.',
      invalidKeyEnv: 'The credential name may contain only letters, digits, and underscores.',
      invalidCount: 'Results must be an integer from 1 to 50.',
      invalidTimeout: 'Timeout must be an integer of at least 1000.',
      invalidChars: 'Snippet length must be an integer of at least 80.'
    }

    const FIELDS = [
      { key: 'baseURL', kind: 'text', label: 'baseURL', hint: 'baseURLHint' },
      { key: 'apiKeyEnv', kind: 'text', label: 'apiKeyEnv', hint: 'apiKeyEnvHint' },
      { key: 'count', kind: 'number', label: 'count', hint: 'countHint', min: 1, max: 50 },
      { key: 'timeoutMs', kind: 'number', label: 'timeoutMs', hint: 'timeoutHint', min: 1000 },
      { key: 'snippetMaxChars', kind: 'number', label: 'snippetMaxChars', hint: 'snippetHint', min: 80 },
      { key: 'needContent', kind: 'boolean', label: 'needContent' },
      { key: 'fetchEnabled', kind: 'boolean', label: 'fetchEnabled' },
      { key: 'contentGuard', kind: 'boolean', label: 'contentGuard' }
    ]

    const STYLES = `
.dsh-web-relay-form{display:flex;flex-direction:column;gap:16px;max-width:640px}
.dsh-web-relay-field{display:flex;flex-direction:column;gap:6px}
.dsh-web-relay-label{font-size:13px;line-height:20px;font-weight:500;color:var(--dsw-alias-label-primary)}
.dsh-web-relay-hint{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.dsh-web-relay-check{display:flex;align-items:center;gap:10px;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary)}
.dsh-web-relay-actions{display:flex;align-items:center;gap:12px}
.dsh-web-relay-status{font-size:12px;line-height:18px;margin:0}
.dsh-web-relay-status[data-kind="error"]{color:var(--dsw-alias-state-error-primary)}
.dsh-web-relay-status[data-kind="info"]{color:var(--dsw-alias-label-secondary)}
`

    function getService(ctx, name) {
      let value
      try {
        value = ctx.get(name)
      } catch (e) {
        value = undefined
      }
      if (value === undefined) value = ctx[name]
      return value
    }

    function injectStyles() {
      if (typeof document === 'undefined') return
      if (document.getElementById('dsh-web-relay-styles') !== null) return
      const style = document.createElement('style')
      style.id = 'dsh-web-relay-styles'
      style.textContent = STYLES
      document.head.appendChild(style)
    }

    function trimBaseURL(value) {
      return String(value ?? '').trim().replace(/\/+$/u, '')
    }

    function validateDraft(draft) {
      const baseURL = trimBaseURL(draft.baseURL)
      let url
      try {
        url = new URL(baseURL)
      } catch (e) {
        return 'invalidBaseURL'
      }
      const local = url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost')
      if (url.protocol !== 'https:' && !local) return 'invalidBaseURL'
      if (/\/(?:search|fetch|messages)$/iu.test(baseURL)) return 'invalidBaseURLPath'
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(String(draft.apiKeyEnv ?? ''))) return 'invalidKeyEnv'
      const count = Number(draft.count)
      if (!Number.isInteger(count) || count < 1 || count > 50) return 'invalidCount'
      const timeout = Number(draft.timeoutMs)
      if (!Number.isInteger(timeout) || timeout < 1000) return 'invalidTimeout'
      const chars = Number(draft.snippetMaxChars)
      if (!Number.isInteger(chars) || chars < 80) return 'invalidChars'
      return undefined
    }

    function normalizeValue(field, value) {
      if (field.kind === 'number') return Number(value)
      if (field.kind === 'boolean') return value !== false
      return field.key === 'baseURL' ? trimBaseURL(value) : String(value ?? '').trim()
    }

    function ConfigPage(props) {
      const t = props.t ?? ((key) => key)
      const state = props.form?.state
      const values = state?.value ?? {}
      const [draft, setDraft] = React.useState(values)
      const [status, setStatus] = React.useState(undefined)

      React.useEffect(() => {
        setDraft(values)
      }, [state?.revision])

      if (props.form === undefined || state === undefined) {
        return React.createElement('p', { className: 'dsh-web-relay-hint' }, t('unavailable'))
      }
      if (state.status === 'loading') {
        return React.createElement('p', { className: 'dsh-web-relay-hint' }, t('loading'))
      }
      if (state.status === 'unavailable') {
        return React.createElement('p', { className: 'dsh-web-relay-hint' }, t('unavailable'))
      }

      const update = (key, value) => {
        setDraft((previous) => ({ ...previous, [key]: value }))
        setStatus(undefined)
      }

      const save = async () => {
        const error = validateDraft(draft)
        if (error !== undefined) {
          setStatus({ kind: 'error', text: t(error) })
          return
        }
        const ops = []
        for (const field of FIELDS) {
          const next = normalizeValue(field, draft[field.key])
          if (next !== values[field.key]) ops.push({ op: 'set', path: [field.key], value: next })
        }
        if (ops.length === 0) {
          setStatus({ kind: 'info', text: t('noChanges') })
          return
        }
        const ok = await props.form.mutate(ops, state.revision)
        setStatus(ok ? { kind: 'info', text: t('saved') } : { kind: 'error', text: t('saveFailed') })
      }

      const reset = () => {
        setDraft(values)
        setStatus(undefined)
      }

      return React.createElement(
        'div',
        { className: 'dsh-web-relay-form' },
        React.createElement('p', { className: 'dsh-web-relay-hint' }, t('intro')),
        ...FIELDS.map((field) => field.kind === 'boolean'
          ? React.createElement(
              'label',
              { className: 'dsh-web-relay-check', key: field.key },
              React.createElement(primitives.Switch, {
                checked: draft[field.key] !== false,
                onChange: (checked) => update(field.key, checked),
                label: t(field.label)
              }),
              React.createElement('span', null, t(field.label))
            )
          : React.createElement(
              'label',
              { className: 'dsh-web-relay-field', key: field.key },
              React.createElement('span', { className: 'dsh-web-relay-label' }, t(field.label)),
              React.createElement(primitives.Input, {
                type: field.kind === 'number' ? 'number' : 'text',
                value: draft[field.key] ?? '',
                min: field.min,
                max: field.max,
                onChange: (event) => update(field.key, event.target.value)
              }),
              React.createElement('span', { className: 'dsh-web-relay-hint' }, t(field.hint))
            )),
        React.createElement(
          'div',
          { className: 'dsh-web-relay-actions' },
          React.createElement(primitives.Button, { variant: 'primary', size: 'sm', onClick: save }, t('save')),
          React.createElement(primitives.Button, { variant: 'outline', size: 'sm', onClick: reset }, t('reset'))
        ),
        status === undefined
          ? null
          : React.createElement('p', { className: 'dsh-web-relay-status', 'data-kind': status.kind }, status.text)
      )
    }

    function apply(ctx) {
      const slots = getService(ctx, 'slots')
      const locale = getService(ctx, 'locale')
      const required = ['Button', 'Input', 'Switch']
      const missing = required.filter((name) => primitives === null || primitives[name] === undefined)

      if (slots === undefined || missing.length > 0) {
        console.warn('[dsh-web-relay] required services unavailable; skipping registration', {
          slots: slots !== undefined,
          primitives: missing
        })
        return
      }

      injectStyles()

      if (locale !== undefined) {
        ctx.effect(() => locale.register(NS, { zh, en }))
      }
      const t = locale !== undefined
        ? locale.bind(NS)
        : (key) => (zh[key] !== undefined ? zh[key] : key)

      ctx.effect(() => slots.inject('plugins.row.config', () => slots.register({
        name: 'plugins.row.config',
        key: ROW_KEY,
        locale: NS
      }, (props) => (props.view === 'summary'
        ? (props.t ?? t)('summary')
        : React.createElement(ConfigPage, { ...props, t: props.t ?? t })))))
    }

    return {
      name: 'dsh-web-relay',
      inject: ['slots', 'locale'],
      apply
    }
  }
})
