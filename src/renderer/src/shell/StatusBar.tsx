import { Fragment, useEffect, useState, type ReactNode } from 'react'
import {
  EMPTY_METRICS,
  formatMetric,
  levelOf,
  memoryPercent,
  sameMetricSource,
  type MetricKind,
  type MetricLevel,
  type MetricSource,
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

type StatusBarProps = {
  /** 当前活动页签对应的来源；来自其它来源（在途旧更新）会被忽略。 */
  source: MetricSource
  /** SSH 目标地址；本地时为空，提示为「来自本机」。 */
  hostLabel?: string
  /** SSH 连接中 / 断开 / 失败时为 false：三项一律显示 —，不回落本机值。 */
  live: boolean
}

/**
 * 状态栏：只显示网络延迟、CPU 占用、内存占用三项真实指标，右对齐；左侧不渲染内容。
 * 主进程采样后经 `metrics:update` 推送；只接受当前活动页签来源的更新，再按阈值着色。
 */
export default function StatusBar({ source, hostLabel, live }: StatusBarProps) {
  const [metrics, setMetrics] = useState<SystemMetrics>(EMPTY_METRICS)
  const sourceKind = source.kind
  const sourceHostId = source.kind === 'ssh' ? source.hostId : null

  // 只收当前来源的更新：切来源瞬间仍可能收到上一来源的在途推送，直接丢弃而不是覆盖已有读数。
  useEffect(
    () =>
      api.metrics.onUpdate((next) => {
        const matches =
          next.source.kind === sourceKind &&
          (sourceKind === 'local' || (next.source.kind === 'ssh' && next.source.hostId === sourceHostId))
        if (!matches) return
        setMetrics(next)
      }),
    [sourceKind, sourceHostId],
  )

  const usable = live && sameMetricSource(metrics.source, source) ? metrics : EMPTY_METRICS
  const sourceTitle = hostLabel ? `来自 ${hostLabel} 的整机指标` : '来自本机的整机指标'

  return (
    <footer className="statusbar" data-testid="statusbar" aria-label="系统指标">
      <div className="statusbar__right">
        {ITEMS.map(({ kind, label }, index) => {
          const view = metricView(kind, usable)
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
                  title={kind === 'network' ? undefined : sourceTitle}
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
