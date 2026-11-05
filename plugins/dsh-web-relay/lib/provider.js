/**
 * dsh-web-relay — relay-backed search and fetch providers.
 *
 * Talks to the DeepSeek-compatible Search / Fetch API directly. No model
 * request is involved; the host's web seam owns selection, cancellation and
 * the final maxResults cap.
 */

const USER_AGENT = 'dsh-web-relay/0.1.2'
const DEFAULT_BASE_URL = 'https://api.deepseek.com/v1/tools'
const DEFAULT_COUNT = 8
const DEFAULT_TIMEOUT_MS = 60000
const DEFAULT_SNIPPET_MAX_CHARS = 1200
const RETRY_BASE_MS = 500
const RETRY_AFTER_MAX_MS = 10000
const OPERATION_SUFFIX = /\/(?:search|fetch|messages)$/iu

class RelayError extends Error {
  constructor(message, code, options = {}) {
    super(message, options)
    this.name = 'RelayError'
    this.code = code
    this.retryable = options.retryable === true
    this.retryAfterMs = options.retryAfterMs
    this.status = options.status
  }
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeBaseURL(value) {
  return typeof value === 'string' ? value.trim().replace(/\/+$/u, '') : ''
}

function isAllowedBaseURL(value) {
  if (typeof value !== 'string' || value.length === 0) return false
  try {
    const url = new URL(value)
    if (url.protocol === 'https:') return true
    return url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost')
  } catch {
    return false
  }
}

function isUsable(options) {
  return isAllowedBaseURL(options.baseURL)
    && !OPERATION_SUFFIX.test(options.baseURL)
    && Number.isInteger(options.count)
    && options.count >= 1
    && options.count <= 50
}

function truncate(value, max) {
  const chars = Array.from(value)
  if (chars.length <= max) return value
  return `${chars.slice(0, max).join('')}…`
}

function pickSnippet(item, max) {
  const candidates = [item.summary, item.snippet, item.content]
  const raw = candidates.find((value) => typeof value === 'string' && value.trim().length > 0)
  if (raw === undefined) return ''
  return truncate(raw.replace(/\s+/gu, ' ').trim(), max)
}

function metadataSuffix(item) {
  const parts = []
  const siteName = decodeSiteName(item.site_name)
  if (siteName.length > 0) parts.push(`站点：${siteName}`)
  if (Number.isFinite(item.authority)) parts.push(`权威度：${item.authority}`)
  if (Number.isFinite(item.rerank_score)) parts.push(`相关度：${item.rerank_score.toFixed(2)}`)
  return parts.length === 0 ? '' : `（${parts.join('；')}）`
}

const HEX_BYTES = /^(?:[0-9a-f]{2}){2,}$/iu

function decodeSiteName(value) {
  if (typeof value !== 'string') return ''
  const text = value.trim()
  if (text.length % 2 !== 0 || !HEX_BYTES.test(text)) return text
  try {
    const bytes = Uint8Array.from(text.match(/../gu).map((pair) => Number.parseInt(pair, 16)))
    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    // Only decode byte strings that produce non-ASCII text; ASCII stays as written.
    if (/[\u0000-\u001f]/u.test(decoded) || !/[^\x00-\x7f]/u.test(decoded)) return text
    return decoded
  } catch {
    return text
  }
}

const PLACEHOLDER_MARKERS = [
  '该内容被adguard/adblock类插件屏蔽',
  '请在微信客户端打开',
  '完成验证后即可继续访问',
  '您的访问出错了',
  'just a moment...',
  'attention required! | cloudflare',
  'enable javascript and cookies to continue'
]

// Generic anti-bot words appear in normal articles, so only check them on short pages.
const SHORT_PAGE_MARKERS = [
  'adguard/adblock',
  '环境异常',
  '请开启javascript',
  '访问过于频繁',
  '人机验证',
  '去验证'
]

const SHORT_PAGE_LIMIT = 600

function detectPlaceholder(title, content) {
  const text = content.trim()
  if (typeof title === 'string' && title.trim() === '微信公众平台' && text.length < SHORT_PAGE_LIMIT) return '微信占位页'
  const lower = `${title ?? ''}\n${text}`.toLowerCase()
  for (const marker of PLACEHOLDER_MARKERS) {
    if (lower.includes(marker)) return `命中拦截页标记：${marker}`
  }
  if (text.length < SHORT_PAGE_LIMIT) {
    for (const marker of SHORT_PAGE_MARKERS) {
      if (lower.includes(marker)) return `命中拦截页标记：${marker}`
    }
  }
  const meaningful = text.replace(/[\s\p{P}\p{S}]/gu, '')
  if (text.length < 400 && meaningful.length < 20) return '正文过短或只有标点'
  return undefined
}

function fetchFailureHint(status) {
  if (status === 404) return '（可能：页面不存在、被目标站点反爬拒绝，或中转站不支持该类型，如 PDF/图片/动态页）'
  if (status === 504) return '（目标页响应超时）'
  if (status >= 500) return '（中转站或目标页暂时不可用）'
  return ''
}

function mapResults(results, snippetMaxChars) {
  const ordered = results
    .filter(isRecord)
    .map((item) => ({
      item,
      score: Number.isFinite(item.rerank_score) ? item.rerank_score : Number.NEGATIVE_INFINITY,
    }))
    .sort((left, right) => right.score - left.score)
  const byURL = new Map()
  const sources = []
  for (const { item } of ordered) {
    const url = typeof item.url === 'string' ? item.url.trim() : ''
    if (url.length === 0) continue
    const title = typeof item.title === 'string' ? item.title.trim() : ''
    const snippet = [pickSnippet(item, snippetMaxChars), metadataSuffix(item)].filter(Boolean).join(' ')
    const publishedAt = typeof item.date === 'string' && item.date.length > 0 ? item.date : undefined
    const existing = byURL.get(url)
    if (existing !== undefined) {
      if (existing.title === undefined && title.length > 0) existing.title = title
      if (snippet.length > 0 && (existing.snippet === undefined || Array.from(snippet).length > Array.from(existing.snippet).length)) {
        existing.snippet = snippet
      }
      if (existing.publishedAt === undefined && publishedAt !== undefined) existing.publishedAt = publishedAt
      continue
    }
    const source = {
      url,
      ...(title.length > 0 ? { title } : {}),
      ...(snippet.length > 0 ? { snippet } : {}),
      ...(publishedAt === undefined ? {} : { publishedAt }),
    }
    byURL.set(url, source)
    sources.push(source)
  }
  return sources
}

function parseRetryAfter(value) {
  if (typeof value !== 'string' || value.length === 0) return RETRY_BASE_MS
  const seconds = Number(value)
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, RETRY_AFTER_MAX_MS)
  const timestamp = Date.parse(value)
  if (Number.isNaN(timestamp)) return RETRY_BASE_MS
  return Math.min(Math.max(timestamp - Date.now(), 0), RETRY_AFTER_MAX_MS)
}

function extractDetail(text) {
  if (typeof text !== 'string' || text.length === 0) return ''
  try {
    const parsed = JSON.parse(text)
    if (isRecord(parsed)) {
      const detail = typeof parsed.error === 'string'
        ? parsed.error
        : isRecord(parsed.error) && typeof parsed.error.message === 'string'
          ? parsed.error.message
          : typeof parsed.message === 'string' ? parsed.message : ''
      return detail.length === 0 ? '' : ` ${truncate(detail, 200)}`
    }
  } catch {
    // fall through to the raw body
  }
  return ` ${truncate(text.replace(/\s+/gu, ' ').trim(), 200)}`
}

function isAbortError(error) {
  return error instanceof DOMException && error.name === 'AbortError'
}

function sleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

class RelayClient {
  constructor(ctx, readOptions, deps = {}) {
    this.ctx = ctx
    this.readOptions = readOptions
    this.fetchImpl = deps.fetch ?? globalThis.fetch
    this.sleep = deps.sleep ?? sleep
    this.env = deps.env ?? process.env
  }

  // Normalize once so availability checks and endpoint joins use the same base URL.
  read() {
    const options = this.readOptions()
    return { ...options, baseURL: normalizeBaseURL(options.baseURL) }
  }

  available() {
    return isUsable(this.read())
  }

  async apiKey(options, signal) {
    if (signal?.aborted === true) throw this.aborted(signal)
    const name = options.apiKeyEnv
    const credentials = this.ctx.get?.('credentials')
    if (credentials?.resolve !== undefined) {
      try {
        const resolved = await credentials.resolve(name)
        if (resolved?.value) return resolved.value
      } catch (error) {
        throw new RelayError(`读取凭据 ${name} 失败：${String(error)}`, 'WEB_PROVIDER_ERROR', { cause: error })
      }
    }
    const ambient = this.env[name]
    if (typeof ambient === 'string' && ambient.length > 0) return ambient
    throw new RelayError(`未找到 ${name}：请在 DSH 凭据中配置该密钥，或在启动环境中导出它。`, 'WEB_PROVIDER_CREDENTIAL_MISSING')
  }

  aborted(signal) {
    return new RelayError('请求已取消', 'WEB_ABORTED', { cause: signal?.reason })
  }

  async post(path, body, signal, options) {
    if (!isAllowedBaseURL(options.baseURL)) {
      throw new RelayError(`baseURL 必须是 https 地址（或本地 http）：${options.baseURL || '（空）'}`, 'WEB_PROVIDER_ERROR')
    }
    if (OPERATION_SUFFIX.test(options.baseURL)) {
      throw new RelayError('baseURL 应写到 .../v1/tools，不要带 /search、/fetch 或 /messages。', 'WEB_PROVIDER_ERROR')
    }
    const endpoint = `${options.baseURL}${path}`
    const key = await this.apiKey(options, signal)
    let lastError
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        return await this.requestOnce(endpoint, key, body, signal, options)
      } catch (error) {
        lastError = error
        if (!(error instanceof RelayError) || !error.retryable || attempt === 1) break
        await this.sleep(error.retryAfterMs ?? RETRY_BASE_MS)
        if (signal?.aborted === true) throw this.aborted(signal)
      }
    }
    throw lastError
  }

  async requestOnce(endpoint, key, body, signal, options) {
    if (signal?.aborted === true) throw this.aborted(signal)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new DOMException('timeout', 'AbortError')), options.timeoutMs)
    const onAbort = () => controller.abort(signal?.reason)
    signal?.addEventListener('abort', onAbort, { once: true })
    let response
    try {
      response = await this.fetchImpl(endpoint, {
        method: 'POST',
        redirect: 'error',
        headers: {
          authorization: `Bearer ${key}`,
          'content-type': 'application/json',
          accept: 'application/json',
          'user-agent': USER_AGENT,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      })
    } catch (error) {
      if (signal?.aborted === true) throw this.aborted(signal)
      if (isAbortError(error) || controller.signal.aborted) {
        throw new RelayError(`请求超时（${options.timeoutMs}ms）：${endpoint}`, 'WEB_PROVIDER_ERROR', { retryable: true, cause: error })
      }
      throw new RelayError(`无法连接中转站 ${endpoint}：${String(error)}`, 'WEB_PROVIDER_ERROR', { retryable: true, cause: error })
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
    const status = response.status
    if (!response.ok) {
      const detail = extractDetail(await response.text().catch(() => ''))
      if (status === 401) {
        throw new RelayError(`鉴权失败（HTTP 401）：key 无效，或该 key 不适用于此端点（本端点要求 Authorization: Bearer）。${detail}`, 'WEB_PROVIDER_ERROR', { status })
      }
      if (status === 402) throw new RelayError(`账号余额不足（HTTP 402）。${detail}`, 'WEB_PROVIDER_ERROR', { status })
      if (status === 429) {
        const retryAfterMs = parseRetryAfter(response.headers.get('retry-after'))
        throw new RelayError(`触发限速（HTTP 429），按 Retry-After ${retryAfterMs}ms 重试一次仍失败。${detail}`, 'WEB_PROVIDER_ERROR', { retryable: true, retryAfterMs, status })
      }
      if (status >= 500) {
        throw new RelayError(`中转站返回 HTTP ${status}，重试一次仍失败：${endpoint}${detail}`, 'WEB_PROVIDER_ERROR', { retryable: status !== 504, status })
      }
      throw new RelayError(`中转站返回 HTTP ${status}：${endpoint}${detail}`, 'WEB_PROVIDER_ERROR', { status })
    }
    const contentType = response.headers.get('content-type') ?? ''
    if (contentType.toLowerCase().includes('text/html')) {
      throw new RelayError(`端点返回了 HTML 而不是 JSON：${endpoint}。请检查 baseURL，应写到 .../v1/tools，不要带 /search 或 /messages。`, 'WEB_PROVIDER_ERROR')
    }
    try {
      return await response.json()
    } catch {
      throw new RelayError(`端点返回了无法解析的响应：${endpoint}。请检查 baseURL 是否为 .../v1/tools。`, 'WEB_PROVIDER_ERROR')
    }
  }
}

class RelaySearchProvider extends RelayClient {
  id = 'relay-search'

  async search(request, signal) {
    const options = this.read()
    const requested = Number.isInteger(request.maxResults) && request.maxResults > 0
      ? request.maxResults
      : options.count
    const count = Math.min(options.count, requested)
    const started = Date.now()
    const data = await this.post('/search', {
      query: request.query,
      count,
      need_content: options.needContent,
    }, signal, options)
    if (!isRecord(data) || !Array.isArray(data.results)) {
      throw new RelayError('搜索接口返回了无效的 results 字段', 'WEB_PROVIDER_ERROR')
    }
    const sources = mapResults(data.results, options.snippetMaxChars)
    this.ctx.logger?.debug?.(`dsh-web-relay: ${options.baseURL}/search query=${JSON.stringify(request.query)} count=${count} results=${sources.length} ${Date.now() - started}ms`)
    return { sources, truncated: false }
  }
}

class RelayFetchProvider extends RelayClient {
  id = 'relay-fetch'

  available() {
    const options = this.read()
    return options.fetchEnabled !== false && isUsable(options)
  }

  async fetch(request, signal) {
    const options = this.read()
    let data
    try {
      data = await this.post('/fetch', { url: request.url }, signal, options)
    } catch (error) {
      if (error instanceof RelayError && error.status !== undefined) {
        return {
          url: request.url,
          statusCode: error.status,
          body: { kind: 'text', content: `${error.message}${fetchFailureHint(error.status)}` },
          truncated: false,
        }
      }
      throw error
    }
    if (!isRecord(data) || typeof data.content !== 'string') {
      throw new RelayError('抓取接口返回了无效的 content 字段', 'WEB_PROVIDER_ERROR')
    }
    if (options.contentGuard !== false) {
      const reason = detectPlaceholder(data.title, data.content)
      if (reason !== undefined) {
        throw new RelayError(`抓取到的页面是拦截或占位页（${reason}），不是正文：${request.url}`, 'WEB_PROVIDER_ERROR')
      }
    }
    return {
      url: request.url,
      statusCode: 200,
      body: { kind: 'text', content: data.content },
      truncated: false,
    }
  }
}

export {
  DEFAULT_BASE_URL,
  DEFAULT_COUNT,
  DEFAULT_SNIPPET_MAX_CHARS,
  DEFAULT_TIMEOUT_MS,
  RelayClient,
  RelayError,
  RelayFetchProvider,
  RelaySearchProvider,
  decodeSiteName,
  detectPlaceholder,
  extractDetail,
  fetchFailureHint,
  isAllowedBaseURL,
  isUsable,
  mapResults,
  normalizeBaseURL,
  parseRetryAfter,
  pickSnippet,
  truncate,
}
