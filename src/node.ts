import * as Sentry from '@sentry/node'
import type { NodeMonitorOptions } from './browser-core'

let initialized = false

export function initNodeMonitor(options: NodeMonitorOptions): boolean {
  if (initialized) return false
  if (options.disabled || process.env.NODE_ENV === 'test' || process.env.SENTRY_DISABLED === '1') {
    return false
  }
  const dsn = options.dsn?.trim()
  if (!dsn) return false

  Sentry.init({
    dsn,
    environment: options.environment || process.env.SENTRY_ENV || process.env.NODE_ENV || 'production',
    release: options.release || process.env.GIT_COMMIT_SHA || undefined,
    tracesSampleRate: options.tracesSampleRate ?? 0.1,
    maxBreadcrumbs: options.maxBreadcrumbs ?? 50,
    initialScope: {
      tags: {
        service: options.serviceName,
      },
    },
  })

  initialized = true
  return true
}

export function captureNodeException(
  error: unknown,
  context?: {
    requestId?: string | null
    method?: string
    path?: string
    status?: number
    userId?: string | number | null
    extra?: Record<string, unknown>
  },
): void {
  if (!initialized) return
  const err = error instanceof Error ? error : new Error(String(error))
  Sentry.withScope((scope) => {
    if (context?.requestId) scope.setTag('trace_id', context.requestId)
    if (context?.method) scope.setTag('http.method', context.method)
    if (context?.path) scope.setTag('http.path', context.path)
    if (typeof context?.status === 'number') scope.setTag('http.status_code', String(context.status))
    if (context?.userId != null) scope.setUser({ id: String(context.userId) })
    if (context?.extra) scope.setContext('request', context.extra)
    Sentry.captureException(err)
  })
}

export function captureSlowNodeRequest(info: {
  requestId?: string
  method: string
  path: string
  status: number
  durationMs: number
  userId?: string | number | null
}): void {
  if (!initialized) return
  Sentry.withScope((scope) => {
    scope.setLevel('warning')
    scope.setTag('monitor.type', 'slow_request')
    if (info.requestId) scope.setTag('trace_id', info.requestId)
    scope.setTag('http.method', info.method)
    scope.setTag('http.path', info.path)
    scope.setTag('http.status_code', String(info.status))
    if (info.userId != null) scope.setUser({ id: String(info.userId) })
    scope.setContext('slow_request', info)
    Sentry.captureMessage(`slow_backend_request: ${info.method} ${info.path} (${info.durationMs}ms)`, 'warning')
  })
}

export { Sentry }
export type { NodeMonitorOptions }
