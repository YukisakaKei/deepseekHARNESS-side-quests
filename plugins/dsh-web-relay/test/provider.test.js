import test from 'node:test'
import assert from 'node:assert/strict'
import {
  RelayError,
  RelayFetchProvider,
  RelaySearchProvider,
  isAllowedBaseURL,
  mapResults,
  normalizeBaseURL,
  parseRetryAfter,
  truncate,
} from '../lib/provider.js'

const OPTIONS = {
  baseURL: 'https://relay.example/v1/tools',
  apiKeyEnv: 'TEST_KEY',
  count: 5,
  needContent: false,
  timeoutMs: 1000,
  snippetMaxChars: 80,
  fetchEnabled: true,
  contentGuard: true,
}

function context() {
  return {
    get: (name) => (name === 'credentials' ? { resolve: async () => ({ value: 'test-key' }) } : undefined),
    logger: { debug() {} },
  }
}

function response(body, options = {}) {
  const status = options.status ?? 200
  return {
    ok: status < 400,
    status,
    headers: new Headers({ 'content-type': options.contentType ?? 'application/json', ...(options.headers ?? {}) }),
    json: async () => {
      if (options.invalidJson === true) throw new SyntaxError('bad json')
      return body
    },
    text: async () => options.text ?? JSON.stringify(body),
  }
}

function searchProvider(deps, options = OPTIONS) {
  return new RelaySearchProvider(context(), () => options, deps)
}

test('mapResults sorts by score, dedupes and merges missing fields', () => {
  const sources = mapResults([
    { url: 'https://a', title: 'A', snippet: 'a', rerank_score: 1, site_name: 'Site', authority: 3, date: '2026-01-01' },
    { url: 'https://b', title: 'B', summary: 'summary text', rerank_score: 3 },
    { url: 'https://a', title: 'A high', rerank_score: 2 },
    { url: '', title: 'bad', rerank_score: 4 },
    { url: 'https://c', title: 'C', content: 'content text', rerank_score: 0 },
  ], 80)

  assert.deepEqual(sources.map((source) => source.url), ['https://b', 'https://a', 'https://c'])
  assert.match(sources[0].snippet, /summary text/)
  assert.match(sources[1].snippet, /站点：Site/)
  assert.match(sources[1].snippet, /权威度：3/)
  assert.match(sources[1].snippet, /相关度：1\.00/)
  assert.equal(sources[1].title, 'A high')
  assert.equal(sources[1].publishedAt, '2026-01-01')
  assert.match(sources[2].snippet, /content text/)
})

test('mapResults truncates snippets without splitting surrogate pairs', () => {
  const sources = mapResults([{ url: 'https://x', summary: 'abcdefghijklmnop' }], 10)
  assert.equal(Array.from(sources[0].snippet).length, 11)
  assert.ok(sources[0].snippet.endsWith('…'))

  const emoji = mapResults([{ url: 'https://y', summary: '😀😀😀' }], 2)
  assert.equal(emoji[0].snippet, '😀😀…')
})

test('search sends the query, count and bearer key', async () => {
  let captured
  const provider = searchProvider({
    fetch: async (url, init) => {
      captured = { url, init }
      return response({
        results: [{ url: 'https://e.com', title: 'T', snippet: 'S', date: '2026-01-01', rerank_score: 1 }],
      })
    },
  })

  const result = await provider.search({ query: 'hello', maxResults: 8 }, undefined)

  assert.equal(captured.url, 'https://relay.example/v1/tools/search')
  assert.equal(captured.init.headers.authorization, 'Bearer test-key')
  assert.deepEqual(JSON.parse(captured.init.body), { query: 'hello', count: 5, need_content: false })
  assert.equal(result.sources.length, 1)
  assert.equal(result.truncated, false)
})

test('empty results are not an error', async () => {
  const provider = searchProvider({ fetch: async () => response({ results: [] }) })
  assert.deepEqual(await provider.search({ query: 'nothing' }, undefined), { sources: [], truncated: false })
})

test('401 reports a Bearer guidance and is not retried', async () => {
  let calls = 0
  const provider = searchProvider({
    fetch: async () => {
      calls += 1
      return response({ error: 'Invalid token' }, { status: 401 })
    },
  })

  await assert.rejects(
    () => provider.search({ query: 'q' }, undefined),
    (error) => error instanceof RelayError && /401/.test(error.message) && /Bearer/.test(error.message),
  )
  assert.equal(calls, 1)
})

test('429 waits for Retry-After and retries once', async () => {
  let calls = 0
  const delays = []
  const provider = searchProvider({
    fetch: async () => {
      calls += 1
      if (calls === 1) return response({ error: 'slow down' }, { status: 429, headers: { 'retry-after': '0' } })
      return response({ results: [{ url: 'https://e.com', title: 'T', snippet: 'S' }] })
    },
    sleep: async (ms) => {
      delays.push(ms)
    },
  })

  const result = await provider.search({ query: 'q' }, undefined)
  assert.equal(calls, 2)
  assert.deepEqual(delays, [0])
  assert.equal(result.sources.length, 1)
})

test('5xx retries once and then reports the endpoint', async () => {
  let calls = 0
  const provider = searchProvider({
    fetch: async () => {
      calls += 1
      return response({ error: 'boom' }, { status: 500 })
    },
    sleep: async () => {},
  })

  await assert.rejects(() => provider.search({ query: 'q' }, undefined), /HTTP 500/)
  assert.equal(calls, 2)
})

test('an HTML response points at the baseURL', async () => {
  const provider = searchProvider({
    fetch: async () => response({}, { contentType: 'text/html', text: '<html></html>' }),
  })

  await assert.rejects(() => provider.search({ query: 'q' }, undefined), /HTML/)
})

test('an unparsable response points at the baseURL', async () => {
  const provider = searchProvider({
    fetch: async () => response({}, { invalidJson: true }),
  })

  await assert.rejects(() => provider.search({ query: 'q' }, undefined), /无法解析/)
})

test('a missing key fails before any request', async () => {
  let calls = 0
  const provider = new RelaySearchProvider(
    { get: () => undefined, logger: {} },
    () => ({ ...OPTIONS, apiKeyEnv: 'MISSING_KEY' }),
    {
      fetch: async () => {
        calls += 1
        return response({})
      },
      env: {},
    },
  )

  await assert.rejects(() => provider.search({ query: 'q' }, undefined), /MISSING_KEY/)
  assert.equal(calls, 0)
})

test('fetch posts the URL and returns text', async () => {
  let captured
  const provider = new RelayFetchProvider(context(), () => ({ ...OPTIONS, contentGuard: false }), {
    fetch: async (url, init) => {
      captured = { url, init }
      return response({ title: 'GitHub', content: '# hi' })
    },
  })

  const result = await provider.fetch({ url: 'https://github.com' }, undefined)
  assert.equal(captured.url, 'https://relay.example/v1/tools/fetch')
  assert.deepEqual(JSON.parse(captured.init.body), { url: 'https://github.com' })
  assert.deepEqual(result, {
    url: 'https://github.com',
    statusCode: 200,
    body: { kind: 'text', content: '# hi' },
    truncated: false,
  })
})

test('availability rejects bad endpoints and disabled fetch', () => {
  assert.equal(searchProvider({}).available(), true)
  assert.equal(new RelaySearchProvider(context(), () => ({ ...OPTIONS, count: 0 })).available(), false)
  assert.equal(new RelaySearchProvider(context(), () => ({ ...OPTIONS, count: 51 })).available(), false)
  assert.equal(new RelaySearchProvider(context(), () => ({ ...OPTIONS, baseURL: 'http://example.com' })).available(), false)
  assert.equal(new RelaySearchProvider(context(), () => ({ ...OPTIONS, baseURL: 'https://relay.example/v1/tools/search' })).available(), false)
  assert.equal(new RelayFetchProvider(context(), () => ({ ...OPTIONS, fetchEnabled: false })).available(), false)
})

test('timeout retries once and reports the timeout', async () => {
  const provider = searchProvider({
    fetch: (url, init) => new Promise((resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
    }),
    sleep: async () => {},
  }, { ...OPTIONS, timeoutMs: 10 })

  await assert.rejects(() => provider.search({ query: 'q' }, undefined), /请求超时/)
})

test('an aborted caller gets WEB_ABORTED', async () => {
  const controller = new AbortController()
  controller.abort()
  const provider = searchProvider({
    fetch: async () => {
      throw new Error('must not fetch')
    },
  })

  await assert.rejects(
    () => provider.search({ query: 'q' }, controller.signal),
    (error) => error instanceof RelayError && error.code === 'WEB_ABORTED',
  )
})

test('helpers cover URL and Retry-After parsing', () => {
  assert.equal(isAllowedBaseURL('https://example.com'), true)
  assert.equal(isAllowedBaseURL('http://127.0.0.1:8080'), true)
  assert.equal(isAllowedBaseURL('http://localhost'), true)
  assert.equal(isAllowedBaseURL('http://example.com'), false)
  assert.equal(isAllowedBaseURL('not a url'), false)
  assert.equal(parseRetryAfter('2'), 2000)
  assert.equal(parseRetryAfter('bad'), 500)
  assert.equal(parseRetryAfter(undefined), 500)
  assert.equal(truncate('😀😀😀', 2), '😀😀…')
})

test('baseURL trailing slashes are normalized before requests', async () => {
  let endpoint
  const provider = new RelaySearchProvider(context(), () => ({ ...OPTIONS, baseURL: 'https://relay.example/v1/tools///' }), {
    fetch: async (url) => {
      endpoint = url
      return response({ results: [] })
    },
  })

  await provider.search({ query: 'q' }, undefined)
  assert.equal(normalizeBaseURL('https://relay.example/v1/tools///'), 'https://relay.example/v1/tools')
  assert.equal(endpoint, 'https://relay.example/v1/tools/search')
})

test('trailing slashes do not hide an operation suffix', () => {
  const provider = new RelaySearchProvider(context(), () => ({ ...OPTIONS, baseURL: 'https://relay.example/v1/tools/search/' }))
  assert.equal(provider.available(), false)
})

test('site names encoded as hex UTF-8 are decoded', () => {
  const sources = mapResults([
    { url: 'https://x', title: 't', site_name: 'e58589e6988ee7bd91', rerank_score: 1 },
    { url: 'https://y', title: 't', site_name: 'deadbeef', rerank_score: 0 },
  ], 80)
  assert.match(sources[0].snippet, /站点：光明网/)
  assert.match(sources[1].snippet, /站点：deadbeef/)
})

test('numeric site names are not mistaken for hex UTF-8', () => {
  const sources = mapResults([
    { url: 'https://x', title: 't', site_name: '2020', rerank_score: 1 },
    { url: 'https://y', title: 't', site_name: '4142', rerank_score: 0 },
  ], 80)
  assert.match(sources[0].snippet, /站点：2020/)
  assert.match(sources[1].snippet, /站点：4142/)
})

test('search sends at most maxResults', async () => {
  let body
  const provider = new RelaySearchProvider(context(), () => ({ ...OPTIONS, count: 20 }), {
    fetch: async (url, init) => {
      body = JSON.parse(init.body)
      return response({ results: [] })
    },
  })

  await provider.search({ query: 'q', maxResults: 8 }, undefined)
  assert.equal(body.count, 8)
})

test('search still treats an HTTP error as an error', async () => {
  const provider = searchProvider({
    fetch: async () => response({ error: 'nope' }, { status: 404 }),
    sleep: async () => {},
  })

  await assert.rejects(() => provider.search({ query: 'q' }, undefined), /404/)
})

test('fetch surfaces the relay HTTP status instead of 200', async () => {
  const provider = new RelayFetchProvider(context(), () => ({ ...OPTIONS, contentGuard: false }), {
    fetch: async () => response({ error: { message: 'failed to fetch URL' } }, { status: 404 }),
    sleep: async () => {},
  })

  const result = await provider.fetch({ url: 'https://missing.example' }, undefined)
  assert.equal(result.statusCode, 404)
  assert.match(result.body.content, /404/)
  assert.match(result.body.content, /PDF|图片|动态页/)
})

test('fetch does not retry a gateway timeout', async () => {
  let calls = 0
  const provider = new RelayFetchProvider(context(), () => ({ ...OPTIONS, contentGuard: false }), {
    fetch: async () => {
      calls += 1
      return response({ error: { message: 'Request timeout' } }, { status: 504 })
    },
    sleep: async () => {},
  })

  const result = await provider.fetch({ url: 'https://slow.example' }, undefined)
  assert.equal(calls, 1)
  assert.equal(result.statusCode, 504)
  assert.match(result.body.content, /超时/)
})

test('fetch rejects blocked placeholder pages', async () => {
  const provider = new RelayFetchProvider(context(), () => OPTIONS, {
    fetch: async () => response({
      title: '哔哩哔哩',
      content: '该内容被AdGuard/AdBlock类插件屏蔽\n\n请检查插件以恢复正常内容展示',
    }),
  })

  await assert.rejects(() => provider.fetch({ url: 'https://www.bilibili.com' }, undefined), /占位页/)
})

test('fetch rejects punctuation-only placeholder pages', async () => {
  const provider = new RelayFetchProvider(context(), () => OPTIONS, {
    fetch: async () => response({ title: '微信公众平台', content: '：\n，\n，\n，\n' }),
  })

  await assert.rejects(() => provider.fetch({ url: 'https://mp.weixin.qq.com/s/x' }, undefined), /占位页/)
})

test('fetch accepts a normal page when the guard is on', async () => {
  const provider = new RelayFetchProvider(context(), () => OPTIONS, {
    fetch: async () => response({
      title: 'Article',
      content: 'This is a normal article body with enough meaningful text. '.repeat(10),
    }),
  })

  const result = await provider.fetch({ url: 'https://example.com/article' }, undefined)
  assert.equal(result.statusCode, 200)
})

test('fetch accepts a long article that mentions 环境异常', async () => {
  const provider = new RelayFetchProvider(context(), () => OPTIONS, {
    fetch: async () => response({
      title: '三角洲ACE报错怎么办？CPU虚拟化/环境异常解决教程',
      content: '本文介绍如何排查环境异常问题，并给出可复现的配置步骤。'.repeat(40),
    }),
  })

  const result = await provider.fetch({ url: 'https://www.taptap.cn/moment/1' }, undefined)
  assert.equal(result.statusCode, 200)
})

test('fetch accepts a long article that mentions AdGuard/AdBlock', async () => {
  const provider = new RelayFetchProvider(context(), () => OPTIONS, {
    fetch: async () => response({
      title: '广告拦截插件评测',
      content: 'AdGuard/AdBlock 这类插件的工作方式和兼容性差异值得单独讨论。'.repeat(40),
    }),
  })

  const result = await provider.fetch({ url: 'https://example.com/adblock-review' }, undefined)
  assert.equal(result.statusCode, 200)
})

test('fetch accepts a long page titled 微信公众平台', async () => {
  const provider = new RelayFetchProvider(context(), () => OPTIONS, {
    fetch: async () => response({
      title: '微信公众平台',
      content: '这是一篇正常文章正文，内容足够长，不应被占位页规则误判。'.repeat(40),
    }),
  })

  const result = await provider.fetch({ url: 'https://mp.weixin.qq.com/s/long' }, undefined)
  assert.equal(result.statusCode, 200)
})

test('fetch still rejects a short page that mentions 环境异常', async () => {
  const provider = new RelayFetchProvider(context(), () => OPTIONS, {
    fetch: async () => response({
      title: '提示',
      content: '当前环境异常，请稍后重试。'.repeat(25),
    }),
  })

  await assert.rejects(() => provider.fetch({ url: 'https://short.example' }, undefined), /占位页/)
})

test('contentGuard can be turned off', async () => {
  const provider = new RelayFetchProvider(context(), () => ({ ...OPTIONS, contentGuard: false }), {
    fetch: async () => response({ title: '微信公众平台', content: '：\n，' }),
  })

  const result = await provider.fetch({ url: 'https://mp.weixin.qq.com/s/x' }, undefined)
  assert.equal(result.statusCode, 200)
})
