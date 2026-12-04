# lluban-monitor

轻量级 GlitchTip / Sentry 业务监控增强 SDK，支持 **React / Vue 3 / Node.js** 多端复用。

## 内置能力
- **前端异常捕获**：未捕获异常、Promise rejection、React ErrorBoundary / Vue errorHandler
- **用户路径打点（Breadcrumbs）**：自动记录路由跳转（pushState / replaceState / popstate / hashchange）、DOM 点击、网络请求，支持 `trackUserAction` 自定义打点与 `setMonitorUser` 关联登录用户
- **前端白屏检测**：首屏及每次切路由后自动检测根节点是否为空或高度异常，防抖上报 `white_screen_detected`
- **慢请求与 5xx 监控**：自动拦截 `fetch` 与 `XMLHttpRequest`（含 Axios），超过阈值（默认 3s，自动排除 SSE/流式接口）上报 `slow_api_request`，5xx 自动上报 `api_server_error`
- **默认降噪 & 控量**：默认 `tracesSampleRate: 0.1`、过滤浏览器扩展与 ResizeObserver 噪音、本地 `localhost` 默认静默

## 安装

```bash
# React 项目
pnpm add lluban-monitor @sentry/react

# Vue 3 项目
pnpm add lluban-monitor @sentry/vue

# Node.js 后端
pnpm add lluban-monitor @sentry/node
```

## 快速使用

### React
```ts
import { initReactMonitor, setMonitorUser, trackUserAction, MonitorErrorBoundary } from 'lluban-monitor/react'

initReactMonitor({
  dsn: 'https://<key>@sentry.lluban.cn/<project_id>',
  environment: 'production',
})

setMonitorUser({ id: user.id, username: user.name })
trackUserAction('click_generate_video', { projectId: '123' })
```

### Vue 3
```ts
import { createApp } from 'vue'
import { initVueMonitor } from 'lluban-monitor/vue'
import App from './App.vue'

const app = createApp(App)
initVueMonitor({
  app,
  dsn: 'https://<key>@sentry.lluban.cn/<project_id>',
  rootSelectorId: 'app',
})
app.mount('#app')
```

### Node.js
```ts
import { initNodeMonitor, captureNodeException, captureSlowNodeRequest } from 'lluban-monitor/node'

initNodeMonitor({
  dsn: process.env.SENTRY_DSN!,
  serviceName: 'tapcanvas-api',
})
```
