import * as Sentry from '@sentry/vue'
import type { App } from 'vue'
import {
  captureAndUploadSnapshot,
  DEFAULT_DENY_URLS,
  DEFAULT_IGNORE_ERRORS,
  installBrowserEnhancements,
  shouldEnableBrowserMonitor,
  type BrowserMonitorOptions,
  type MonitorUser,
} from './browser-core'

export interface VueMonitorOptions extends BrowserMonitorOptions {
  app: App
}

let initialized = false

export function initVueMonitor(options: VueMonitorOptions): boolean {
  if (initialized || !shouldEnableBrowserMonitor(options)) return false

  Sentry.init({
    app: options.app,
    dsn: options.dsn.trim(),
    environment: options.environment || 'production',
    release: options.release || undefined,
    integrations: [Sentry.browserTracingIntegration()],
    tracesSampleRate: options.tracesSampleRate ?? 0.1,
    maxBreadcrumbs: options.maxBreadcrumbs ?? 60,
    ignoreErrors: [...DEFAULT_IGNORE_ERRORS, ...(options.ignoreErrors ?? [])],
    denyUrls: DEFAULT_DENY_URLS,
  })

  initialized = true
  installBrowserEnhancements(Sentry, { rootSelectorId: 'app', ...options })
  return true
}

export function setMonitorUser(user: MonitorUser | null): void {
  if (!initialized) return
  if (!user || (!user.id && !user.username && !user.email)) {
    Sentry.setUser(null)
    return
  }
  Sentry.setUser({
    id: user.id != null ? String(user.id) : undefined,
    username: user.username || undefined,
    email: user.email || undefined,
  })
}

export function trackUserAction(action: string, data?: Record<string, unknown>): void {
  if (!initialized) return
  Sentry.addBreadcrumb({
    category: 'user.action',
    type: 'user',
    level: 'info',
    message: action,
    data,
  })
}

export function captureFrontendException(error: unknown, context?: Record<string, unknown>): void {
  if (!initialized) return
  const err = error instanceof Error ? error : new Error(String(error))
  void captureAndUploadSnapshot().then((snapshot) => {
    Sentry.withScope((scope) => {
      if (snapshot) {
        scope.setTag('snapshot.available', 'true')
        scope.setContext('snapshot', snapshot)
      }
      if (context) scope.setContext('extra', context)
      Sentry.captureException(err)
    })
  })
}

export { Sentry }
export type { BrowserMonitorOptions, MonitorUser }
