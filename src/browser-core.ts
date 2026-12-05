export interface MonitorUser {
  id?: string | number | null
  username?: string | null
  email?: string | null
}

export interface BrowserMonitorOptions {
  /** GlitchTip / Sentry DSN */
  dsn: string
  /** Environment name, e.g. 'production' | 'staging' */
  environment?: string
  /** App release / git sha */
  release?: string
  /** Root DOM element ID for white-screen detection (default: 'root') */
  rootSelectorId?: string
  /** Delay in ms before checking white screen after load/navigation (default: 4500) */
  whiteScreenDelayMs?: number
  /** Threshold in ms to report slow API requests (default: 3000) */
  slowRequestThresholdMs?: number
  /** Regex pattern for streaming/long-lived endpoints excluded from slow-request alerts */
  streamingPathPattern?: RegExp
  /** Performance traces sample rate 0..1 (default: 0.1) */
  tracesSampleRate?: number
  /** Max breadcrumbs kept per event (default: 60) */
  maxBreadcrumbs?: number
  /** Enable monitor on localhost (default: false) */
  enableInDev?: boolean
  /** Explicitly disable monitor (default: false) */
  disabled?: boolean
  /** Monitor window.fetch requests (default: true) */
  monitorFetch?: boolean
  /** Monitor XMLHttpRequest requests (default: true) */
  monitorXhr?: boolean
  /** Additional ignoreErrors patterns */
  ignoreErrors?: Array<string | RegExp>
}

export interface NodeMonitorOptions {
  /** GlitchTip / Sentry DSN */
  dsn: string
  /** Service tag, e.g. 'tapcanvas-api' */
  serviceName: string
  /** Environment name (default: process.env.NODE_ENV || 'production') */
  environment?: string
  /** Release / git commit sha */
  release?: string
  /** Performance traces sample rate 0..1 (default: 0.1) */
  tracesSampleRate?: number
  /** Max breadcrumbs kept per event (default: 50) */
  maxBreadcrumbs?: number
  /** Explicitly disable monitor (default: false) */
  disabled?: boolean
}

export interface SentryLikeBrowserClient {
  addBreadcrumb: (breadcrumb: Record<string, unknown>) => void
  withScope: (callback: (scope: {
    setLevel: (level: 'fatal' | 'error' | 'warning' | 'log' | 'info' | 'debug') => void
    setTag: (key: string, value: string) => void
    setContext: (name: string, context: Record<string, unknown>) => void
    setFingerprint?: (fingerprint: string[]) => void
  }) => void) => void
  captureMessage: (message: string, level?: 'fatal' | 'error' | 'warning' | 'log' | 'info' | 'debug') => void
  captureException: (exception: unknown) => void
}

export const DEFAULT_IGNORE_ERRORS: Array<string | RegExp> = [
  'ResizeObserver loop limit exceeded',
  'ResizeObserver loop completed with undelivered notifications',
  'Non-Error promise rejection captured',
  'AbortError',
  'The user aborted a request',
  /Loading chunk \d+ failed/i,
  /chrome-extension:\/\//i,
  /moz-extension:\/\//i,
]

export const DEFAULT_DENY_URLS: RegExp[] = [
  /extensions\//i,
  /^chrome:\/\//i,
  /^chrome-extension:\/\//i,
  /^moz-extension:\/\//i,
]

const DEFAULT_STREAMING_PATTERN = /\/(chat|stream|sse|events|ws|realtime|upload|compose|new_api_model\/image|generate)(\/|$|\?)/i

function normalizePathForGrouping(path: string): string {
  return path
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ':uuid')
    .replace(/\/(dev-[a-z0-9-]+|\d{4,}|[0-9a-f]{16,})(?=\/|$)/gi, '/:id')
}

function makeTypedError(name: string, message: string): Error {
  const err = new Error(message)
  err.name = name
  return err
}

export function isLocalhostBrowser(): boolean {
  if (typeof window === 'undefined') return true
  const host = window.location.hostname
  return host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0' || host.endsWith('.local')
}

export function shouldEnableBrowserMonitor(options: BrowserMonitorOptions): boolean {
  if (typeof window === 'undefined') return false
  if (options.disabled) return false
  if (!options.dsn?.trim()) return false
  if (isLocalhostBrowser() && !options.enableInDev) return false
  return true
}

function normalizeUrl(input: RequestInfo | URL): { url: string; path: string } {
  try {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const parsed = new URL(raw, window.location.origin)
    return { url: parsed.origin + parsed.pathname, path: parsed.pathname }
  } catch {
    const fallback = typeof input === 'string' ? input : ''
    return { url: fallback, path: fallback }
  }
}

export function installBrowserEnhancements(
  client: SentryLikeBrowserClient,
  options: BrowserMonitorOptions,
): void {
  if (typeof window === 'undefined') return

  const rootId = options.rootSelectorId || 'root'
  const whiteScreenDelayMs = options.whiteScreenDelayMs ?? 4500
  const slowThresholdMs = options.slowRequestThresholdMs ?? 3000
  const streamingPattern = options.streamingPathPattern ?? DEFAULT_STREAMING_PATTERN

  let dsnHost = ''
  try {
    dsnHost = new URL(options.dsn).host
  } catch {
    dsnHost = ''
  }

  // 1. White-screen detector
  const reportedRoutes = new Set<string>()
  let timer: number | null = null

  const scheduleWhiteScreenCheck = () => {
    if (timer !== null) window.clearTimeout(timer)
    const route = window.location.pathname + window.location.hash
    timer = window.setTimeout(() => {
      timer = null
      if (reportedRoutes.has(route)) return
      const root = document.getElementById(rootId)
      const rect = root?.getBoundingClientRect()
      const childCount = root?.childElementCount ?? 0
      const textLen = (root?.innerText || '').trim().length
      const hasVisual = Boolean(root?.querySelector('canvas, svg, img, video'))
      const isEmpty = !root || childCount === 0 || ((rect?.height ?? 0) < 40 && textLen === 0 && !hasVisual)
      if (!isEmpty) return

      reportedRoutes.add(route)
      client.withScope((scope) => {
        scope.setLevel('error')
        scope.setTag('monitor.type', 'white_screen')
        scope.setTag('route', route)
        scope.setFingerprint?.(['white_screen', route])
        scope.setContext('white_screen', {
          route,
          href: window.location.href,
          rootId,
          childCount,
          rootHeight: rect?.height ?? 0,
          textLen,
          readyState: document.readyState,
        })
        client.captureException(makeTypedError('WhiteScreenDetected', route))
      })
    }, whiteScreenDelayMs)
  }

  // 2. Navigation breadcrumbs
  let lastHref = window.location.pathname + window.location.search + window.location.hash
  const recordNav = (trigger: string) => {
    const nextHref = window.location.pathname + window.location.search + window.location.hash
    if (nextHref === lastHref) return
    const from = lastHref
    lastHref = nextHref
    client.addBreadcrumb({
      category: 'navigation',
      type: 'navigation',
      level: 'info',
      message: `${from} -> ${nextHref}`,
      data: { from, to: nextHref, trigger },
    })
    scheduleWhiteScreenCheck()
  }

  const origPush = window.history.pushState.bind(window.history)
  window.history.pushState = function patchedPushState(...args) {
    origPush(...args)
    recordNav('pushState')
  }
  const origReplace = window.history.replaceState.bind(window.history)
  window.history.replaceState = function patchedReplaceState(...args) {
    origReplace(...args)
    recordNav('replaceState')
  }
  window.addEventListener('popstate', () => recordNav('popstate'))
  window.addEventListener('hashchange', () => recordNav('hashchange'))

  // 3. Fetch slow-request & 5xx monitor
  const reportHttpOutcome = (
    method: string,
    url: string,
    path: string,
    status: number,
    durationMs: number,
    traceId?: string,
  ) => {
    const groupPath = normalizePathForGrouping(path)
    if (status >= 500) {
      client.withScope((scope) => {
        scope.setLevel('error')
        scope.setTag('monitor.type', 'api_5xx')
        scope.setTag('http.method', method)
        scope.setTag('http.status_code', String(status))
        scope.setTag('api.path', groupPath)
        if (traceId) scope.setTag('trace_id', traceId)
        scope.setFingerprint?.(['api_5xx', method, groupPath, String(status)])
        scope.setContext('api_request', { method, url, path, status, durationMs, traceId })
        client.captureException(makeTypedError('ApiServerError', `${method} ${groupPath} (${status})`))
      })
    } else if (durationMs >= slowThresholdMs && !streamingPattern.test(path)) {
      client.withScope((scope) => {
        scope.setLevel('warning')
        scope.setTag('monitor.type', 'slow_request')
        scope.setTag('http.method', method)
        scope.setTag('http.status_code', String(status))
        scope.setTag('api.path', groupPath)
        if (traceId) scope.setTag('trace_id', traceId)
        scope.setFingerprint?.(['slow_request', method, groupPath])
        scope.setContext('slow_request', { method, url, path, status, durationMs, traceId })
        client.captureException(makeTypedError('SlowApiRequest', `${method} ${groupPath} (>=${slowThresholdMs}ms)`))
      })
    }
  }

  if (options.monitorFetch !== false && typeof window.fetch === 'function') {
    const origFetch = window.fetch.bind(window)
    window.fetch = async function monitoredFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
      const { url, path } = normalizeUrl(input)
      if (dsnHost && url.includes(dsnHost)) return origFetch(input, init)
      const method = (init?.method || (input instanceof Request ? input.method : 'GET') || 'GET').toUpperCase()
      const startedAt = performance.now()
      try {
        const response = await origFetch(input, init)
        const durationMs = Math.round(performance.now() - startedAt)
        const traceId = response.headers.get('x-trace-id') || response.headers.get('x-request-id') || undefined
        reportHttpOutcome(method, url, path, response.status, durationMs, traceId)
        return response
      } catch (error) {
        const isAbort = error instanceof DOMException && error.name === 'AbortError'
        if (!isAbort) {
          client.addBreadcrumb({
            category: 'http.error',
            level: 'error',
            message: `${method} ${path} network error`,
            data: { method, path, durationMs: Math.round(performance.now() - startedAt) },
          })
        }
        throw error
      }
    }
  }

  // 4. XHR slow-request & 5xx monitor (covers axios)
  if (options.monitorXhr !== false && typeof XMLHttpRequest !== 'undefined') {
    const origOpen = XMLHttpRequest.prototype.open
    const origSend = XMLHttpRequest.prototype.send

    XMLHttpRequest.prototype.open = function patchedOpen(
      method: string,
      url: string | URL,
      async: boolean = true,
      username?: string | null,
      password?: string | null,
    ) {
      ;(this as unknown as Record<string, unknown>).__lluban_mon_method = method.toUpperCase()
      ;(this as unknown as Record<string, unknown>).__lluban_mon_url = String(url)
      return origOpen.call(this, method, url, async, username ?? null, password ?? null)
    }

    XMLHttpRequest.prototype.send = function patchedSend(body?: Document | XMLHttpRequestBodyInit | null) {
      const meta = this as unknown as Record<string, unknown>
      const urlStr = String(meta.__lluban_mon_url || '')
      const method = String(meta.__lluban_mon_method || 'GET')
      if (!dsnHost || !urlStr.includes(dsnHost)) {
        const startedAt = performance.now()
        this.addEventListener('loadend', () => {
          const durationMs = Math.round(performance.now() - startedAt)
          const { url, path } = normalizeUrl(urlStr)
          const traceId = this.getResponseHeader?.('x-trace-id') || this.getResponseHeader?.('x-request-id') || undefined
          reportHttpOutcome(method, url, path, this.status, durationMs, traceId)
        })
      }
      return origSend.call(this, body)
    }
  }

  scheduleWhiteScreenCheck()
}
