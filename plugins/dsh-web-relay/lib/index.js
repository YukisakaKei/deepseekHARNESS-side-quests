// dsh-web-relay — host half.
//
// Registers a relay-backed search provider and fetch provider with the host's
// web seam. No model request is involved; this package's bundle patch selects
// the two provider ids and the row config supplies the endpoint and key name.
import z from '@deepseek-ai/schemastery'
import {
  DEFAULT_BASE_URL,
  DEFAULT_COUNT,
  DEFAULT_SNIPPET_MAX_CHARS,
  DEFAULT_TIMEOUT_MS,
  RelayFetchProvider,
  RelaySearchProvider,
} from './provider.js'

export const name = 'dsh-web-relay'
export const inject = ['web']

export const Config = z.object({
  baseURL: z.string().default(DEFAULT_BASE_URL).volatile(),
  apiKeyEnv: z.string().default('DEEPSEEK_API_KEY').volatile(),
  count: z.number().step(1).min(1).max(50).default(DEFAULT_COUNT).volatile(),
  needContent: z.boolean().default(false).volatile(),
  timeoutMs: z.number().step(1).min(1000).default(DEFAULT_TIMEOUT_MS).volatile(),
  snippetMaxChars: z.number().step(1).min(80).default(DEFAULT_SNIPPET_MAX_CHARS).volatile(),
  fetchEnabled: z.boolean().default(true).volatile(),
  contentGuard: z.boolean().default(true).volatile(),
})

function readOptions(config) {
  return {
    baseURL: config.baseURL.get(),
    apiKeyEnv: config.apiKeyEnv.get(),
    count: config.count.get(),
    needContent: config.needContent.get(),
    timeoutMs: config.timeoutMs.get(),
    snippetMaxChars: config.snippetMaxChars.get(),
    fetchEnabled: config.fetchEnabled.get(),
    contentGuard: config.contentGuard.get(),
  }
}

export function apply(ctx, config) {
  try {
    const web = ctx.get?.('web') ?? ctx.web
    if (web === undefined) {
      ctx.logger?.warn?.('dsh-web-relay: web service unavailable')
      return
    }
    ctx.effect(function* () {
      const read = () => readOptions(config)
      const disposeSearch = web.registerSearchProvider(new RelaySearchProvider(ctx, read))
      yield () => disposeSearch()
      const disposeFetch = web.registerFetchProvider(new RelayFetchProvider(ctx, read))
      yield () => disposeFetch()
    }, 'dsh-web-relay: providers')
  } catch (error) {
    ctx.logger?.error?.('dsh-web-relay: registration failed', error)
  }
}
