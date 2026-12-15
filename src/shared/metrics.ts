/** 系统指标：类型、阈值与格式化。主进程采样与渲染进程着色共用同一套口径。 */

export type MetricKind = 'network' | 'cpu' | 'memory'
export type MetricLevel = 'ok' | 'warn' | 'danger'

/**
 * 主进程采样结果，取不到的项为 null。
 * cpu 为整机使用率（百分比），memoryUsed / memoryTotal 为 GB，rtt 为当前 SSH 会话的毫秒往返耗时。
 */
export type SystemMetrics = {
  cpu: number | null
  memoryUsed: number | null
  memoryTotal: number | null
  rtt: number | null
}

export const EMPTY_METRICS: SystemMetrics = {
  cpu: null,
  memoryUsed: null,
  memoryTotal: null,
  rtt: null,
}

/** 阈值：网络 <50 正常、50–150 警告、>150 异常；CPU <70 / 70–90 / >90；内存 <75 / 75–90 / >90。 */
export function levelOf(kind: MetricKind, value: number): MetricLevel {
  switch (kind) {
    case 'network':
      return value < 50 ? 'ok' : value <= 150 ? 'warn' : 'danger'
    case 'cpu':
      return value < 70 ? 'ok' : value <= 90 ? 'warn' : 'danger'
    case 'memory':
      return value < 75 ? 'ok' : value <= 90 ? 'warn' : 'danger'
  }
}

/** 内存占用百分比；任一值缺失或总量非正时返回 null。 */
export function memoryPercent(used: number | null, total: number | null): number | null {
  if (used === null || total === null || !Number.isFinite(used) || !Number.isFinite(total) || total <= 0) return null
  return (used / total) * 100
}

function trimTotal(total: number): string {
  const fixed = total.toFixed(1)
  return fixed.endsWith('.0') ? fixed.slice(0, -2) : fixed
}

/**
 * 展示文本：网络 `${ms} ms`、CPU `${n}%`、内存 `${used} / ${total} GB`；缺值一律 `—`。
 * 内存的 total 省略或非法时无法组成两端数字，同样显示 `—`。
 */
export function formatMetric(kind: MetricKind, value: number | null, total?: number | null): string {
  if (value === null || !Number.isFinite(value)) return '—'
  switch (kind) {
    case 'network':
      return `${Math.round(value)} ms`
    case 'cpu':
      return `${Math.round(value)}%`
    case 'memory':
      if (total === undefined || total === null || !Number.isFinite(total)) return '—'
      return `${value.toFixed(1)} / ${trimTotal(total)} GB`
  }
}
