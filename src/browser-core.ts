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
  /** Enable viewport snapshot capture on white-screen & severe frontend errors (default: true) */
  enableSnapshot?: boolean
  /** Snapshot upload endpoint (default: auto-derived from DSN host as https://<host>/_sso/snapshots) */
  snapshotEndpoint?: string
  /** Minimum interval in ms between snapshots per session (default: 60000) */
  snapshotCooldownMs?: number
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
  'signal is aborted without reason',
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

const DEFAULT_STREAMING_PATTERN =
  /(\/(chat|stream|sse|events|ws|realtime|upload|compose|new_api_model\/image|generate)(\/|$|\?)|\/canvas-events(\/|$|\?)|^\/version\.json$|^\/cdn-cgi\/|^\/assets\/)/i
const NOISE_SLOW_HOST_RE = /^https?:\/\/[^/]*(?:aliyuncs\.com|myqcloud\.com|qiniucdn\.com|amazonaws\.com|r2\.cloudflarestorage\.com|umami\.lluban\.cn)/i

export function normalizePathForGrouping(path: string): string {
  return path
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ':uuid')
    .replace(
      /\/(?:[a-z][a-z0-9_-]*-(?:(?=[a-f0-9]*\d)[0-9a-f]{12,}|[0-9a-f]{16,})[^/]*|\d{8}-[0-9a-f]{6,}[^/]*|dev-[^/]+|\d+|[0-9a-f]{16,})(?=\/|$)/gi,
      '/:id',
    )
}

function makeTypedError(name: string, message: string): Error {
  const err = new Error(message)
  err.name = name
  return err
}

let lastSnapshotAt = 0
let activeSnapshotConfig: {
  enabled: boolean
  endpoint: string
  sentryKey: string
  cooldownMs: number
} | null = null

export function configureSnapshotRuntime(options: BrowserMonitorOptions): void {
  if (options.enableSnapshot === false) {
    activeSnapshotConfig = { enabled: false, endpoint: '', sentryKey: '', cooldownMs: 60000 }
    return
  }
  try {
    const parsed = new URL(options.dsn.trim())
    const sentryKey = parsed.username || ''
    const endpoint = options.snapshotEndpoint?.trim() || `${parsed.origin}/_sso/snapshots`
    activeSnapshotConfig = {
      enabled: Boolean(sentryKey && endpoint),
      endpoint,
      sentryKey,
      cooldownMs: options.snapshotCooldownMs ?? 60_000,
    }
  } catch {
    activeSnapshotConfig = { enabled: false, endpoint: '', sentryKey: '', cooldownMs: 60000 }
  }
}

export async function captureAndUploadSnapshot(rawFetch?: typeof window.fetch): Promise<{
  preview_url: string
  bytes: number
  viewport: string
} | null> {
  if (typeof window === 'undefined' || typeof document === 'undefined') return null
  if (!activeSnapshotConfig?.enabled) return null

  const now = Date.now()
  if (now - lastSnapshotAt < activeSnapshotConfig.cooldownMs) return null
  lastSnapshotAt = now

  try {
    const { domToBlob } = await import('modern-screenshot')
    const blob = await domToBlob(document.documentElement, {
      scale: 0.5,
      quality: 0.55,
      type: 'image/jpeg',
      width: window.innerWidth,
      height: window.innerHeight,
      timeout: 3500,
      filter: (node) => {
        if (node instanceof HTMLInputElement && node.type === 'password') return false
        if (node instanceof HTMLElement && node.hasAttribute('data-monitor-mask')) return false
        return true
      },
    })
    if (!blob || blob.size === 0 || blob.size > 440 * 1024) return null

    const fetchFn = rawFetch || window.fetch.bind(window)
    const resp = await fetchFn(activeSnapshotConfig.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': blob.type || 'image/jpeg',
        'X-Sentry-Key': activeSnapshotConfig.sentryKey,
      },
      body: blob,
      keepalive: true,
    })
    if (!resp.ok) return null
    const data = (await resp.json()) as { url?: string; bytes?: number }
    if (!data?.url) return null
    return {
      preview_url: data.url,
      bytes: data.bytes ?? blob.size,
      viewport: `${window.innerWidth}x${window.innerHeight}`,
    }
  } catch {
    return null
  }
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

function normalizeUrl(input: RequestInfo | URL): { url: string; path: string; isHttp: boolean } {
  try {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    const parsed = new URL(raw, window.location.origin)
    const isHttp = parsed.protocol === 'http:' || parsed.protocol === 'https:'
    return isHttp
      ? { url: parsed.origin + parsed.pathname, path: parsed.pathname, isHttp }
      : { url: parsed.href, path: parsed.href, isHttp }
  } catch {
    const fallback = typeof input === 'string' ? input : ''
    return {
      url: fallback,
      path: fallback,
      isHttp: !/^(?:blob:|data:|file:|chrome-extension:|moz-extension:)/i.test(fallback),
    }
  }
}

export function installBrowserEnhancements(
  client: SentryLikeBrowserClient,
  options: BrowserMonitorOptions,
): void {
  if (typeof window === 'undefined') return
  configureSnapshotRuntime(options)
  const nativeFetch = typeof window.fetch === 'function' ? window.fetch.bind(window) : undefined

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
      const hasVisual =
        Boolean(root?.querySelector('canvas, svg, img, video')) ||
        Array.from(root?.querySelectorAll('iframe') || []).some((el) => el.getBoundingClientRect().height >= 40)
      const isEmpty = !root || childCount === 0 || ((rect?.height ?? 0) < 40 && textLen === 0 && !hasVisual)
      if (!isEmpty) return

      reportedRoutes.add(route)
      void captureAndUploadSnapshot(nativeFetch).then((snapshot) => {
        client.withScope((scope) => {
          scope.setLevel('error')
          scope.setTag('monitor.type', 'white_screen')
          scope.setTag('route', route)
          if (snapshot) {
            scope.setTag('snapshot.available', 'true')
            scope.setContext('snapshot', snapshot)
          }
          scope.setFingerprint?.(['white_screen', route])
          scope.setContext('white_screen', {
            route,
            href: window.location.href,
            rootId,
            childCount,
            rootHeight: rect?.height ?? 0,
            textLen,
            readyState: document.readyState,
            snapshotUrl: snapshot?.preview_url || null,
          })
          client.captureException(makeTypedError('WhiteScreenDetected', route))
        })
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
    } else if (
      durationMs >= slowThresholdMs &&
      !streamingPattern.test(path) &&
      !NOISE_SLOW_HOST_RE.test(url)
    ) {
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
    let isPageUnloading = false
    let unloadResetTimer: number | null = null
    const markUnloading = (allowReset: boolean) => {
      isPageUnloading = true
      if (unloadResetTimer !== null) {
        window.clearTimeout(unloadResetTimer)
        unloadResetTimer = null
      }
      if (allowReset) {
        unloadResetTimer = window.setTimeout(() => {
          unloadResetTimer = null
          isPageUnloading = false
        }, 5000)
      }
    }
    const clearUnloading = () => {
      isPageUnloading = false
      if (unloadResetTimer !== null) {
        window.clearTimeout(unloadResetTimer)
        unloadResetTimer = null
      }
    }
    window.addEventListener('beforeunload', () => markUnloading(true), { capture: true })
    window.addEventListener('pagehide', () => markUnloading(false), { capture: true })
    window.addEventListener('pageshow', clearUnloading)
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') clearUnloading()
    })

    const origFetch = window.fetch.bind(window)
    window.fetch = async function monitoredFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
      const { url, path, isHttp } = normalizeUrl(input)
      if (!isHttp || (dsnHost && url.includes(dsnHost))) return origFetch(input, init)
      const method = (init?.method || (input instanceof Request ? input.method : 'GET') || 'GET').toUpperCase()
      const startedAt = performance.now()
      try {
        const response = await origFetch(input, init)
        const durationMs = Math.round(performance.now() - startedAt)
        const traceId = response.headers.get('x-trace-id') || response.headers.get('x-request-id') || undefined
        reportHttpOutcome(method, url, path, response.status, durationMs, traceId)
        return response
      } catch (error) {
        const isAbort =
          (error instanceof DOMException && error.name === 'AbortError') ||
          (error instanceof Error && error.name === 'AbortError')
        const isNavCancel =
          isPageUnloading &&
          error instanceof TypeError &&
          /failed to fetch|load failed|networkerror/i.test(error.message || '')
        if (!isAbort && !isNavCancel) {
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
          const { url, path, isHttp } = normalizeUrl(urlStr)
          if (!isHttp) return
          const traceId = this.getResponseHeader?.('x-trace-id') || this.getResponseHeader?.('x-request-id') || undefined
          reportHttpOutcome(method, url, path, this.status, durationMs, traceId)
        })
      }
      return origSend.call(this, body)
    }
  }

  scheduleWhiteScreenCheck()
}
