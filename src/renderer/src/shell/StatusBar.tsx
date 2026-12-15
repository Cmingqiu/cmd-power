import { Fragment, useEffect, useState, type ReactNode } from 'react'
import {
  EMPTY_METRICS,
  formatMetric,
  levelOf,
  memoryPercent,
  type MetricKind,
  type MetricLevel,
  type SystemMetrics,
} from '../../../shared/metrics'
import { api } from '../api'

/** 线性小图标，路径取自设计稿的 i-activity / i-cpu / i-mem。 */
const ICONS: Record<MetricKind, ReactNode> = {
  network: (
    <svg className="metric__icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M3 12h3.5l2.5-7 4 14 2.5-7H21" />
    </svg>
  ),
  cpu: (
    <svg className="metric__icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <rect x="6" y="6" width="12" height="12" rx="2.5" />
      <rect x="9.5" y="9.5" width="5" height="5" rx="1" />
      <path d="M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3" />
    </svg>
  ),
  memory: (
    <svg className="metric__icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <rect x="3" y="7" width="18" height="10" rx="2" />
      <path d="M7 11v2M11 11v2M15 11v2M19 11v2" />
      <path d="M6 17v2M12 17v2M18 17v2" />
    </svg>
  ),
}

const ITEMS: readonly { kind: MetricKind; label: string }[] = [
  { kind: 'network', label: 'Network' },
  { kind: 'cpu', label: 'CPU' },
  { kind: 'memory', label: 'Memory' },
]

type MetricView = {
  text: string
  level: MetricLevel
  empty: boolean
}

/** 显示文本与着色都从同一次读数推导；缺值不参与阈值判定。 */
function metricView(kind: MetricKind, metrics: SystemMetrics): MetricView {
  const raw =
    kind === 'network'
      ? metrics.rtt
      : kind === 'cpu'
        ? metrics.cpu
        : memoryPercent(metrics.memoryUsed, metrics.memoryTotal)
  const empty = raw === null || !Number.isFinite(raw)
  const text = kind === 'memory' ? formatMetric('memory', metrics.memoryUsed, metrics.memoryTotal) : formatMetric(kind, raw)
  return { text, level: empty ? 'ok' : levelOf(kind, raw), empty }
}

/**
 * 状态栏：只显示网络延迟、CPU 占用、内存占用三项真实指标，右对齐；左侧不渲染内容。
 * 主进程采样后经 `metrics:update` 推送，本地/无会话时网络项由主进程给 null，渲染为中性 —。
 */
export default function StatusBar() {
  const [metrics, setMetrics] = useState<SystemMetrics>(EMPTY_METRICS)

  useEffect(() => api.metrics.onUpdate(setMetrics), [])

  return (
    <footer className="statusbar" data-testid="statusbar" aria-label="系统指标">
      <div className="statusbar__right">
        {ITEMS.map(({ kind, label }, index) => {
          const view = metricView(kind, metrics)
          return (
            <Fragment key={kind}>
              {index > 0 && <span className="metric-sep" aria-hidden="true" />}
              <span className={`metric metric--${kind}`} data-metric={kind}>
                {ICONS[kind]}
                <span className="metric__label">{label}</span>
                <b
                  className="metric__value"
                  data-testid={`metric-${kind}`}
                  data-level={view.level}
                  data-empty={view.empty ? 'true' : 'false'}
                >
                  {view.text}
                </b>
              </span>
            </Fragment>
          )
        })}
      </div>
    </footer>
  )
}
