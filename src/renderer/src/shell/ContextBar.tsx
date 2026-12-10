import type { Tab, TabStatus } from '../tabs'
import { contextPath } from './context-path'
import { useToggleMaximizeOnDoubleClick } from './useToggleMaximizeOnDoubleClick'
import WindowControls from './WindowControls'

/** 连接状态的四个文案：与 spec 一一对应，不夹带错误详情。 */
export const STATE_TEXT: Record<TabStatus, string> = {
  connecting: '连接中',
  connected: '已连接',
  closed: '已断开',
  failed: '连接失败',
}

type Props = {
  /** 当前活动会话；启动首帧还没建标签时是 undefined。 */
  tab?: Tab
}

/**
 * 上下文栏：会话名、路径、连接状态。与终端同底色、无下边框，属于终端区而不是标题栏；
 * 最右端是自绘窗口三键，分支节点由 T14 接入。
 */
export default function ContextBar({ tab }: Props) {
  const path = contextPath(tab)
  const status = tab?.status
  const onDoubleClick = useToggleMaximizeOnDoubleClick()

  return (
    <div className="ctxbar" data-testid="ctxbar" onDoubleClick={onDoubleClick}>
      <div className="ctxbar__title">
        <span className="ctxbar__name" data-testid="ctxbar-name">
          {tab?.title}
        </span>
        <span className="ctxbar__sep" aria-hidden="true" />
        <span className="ctxbar__path" data-testid="ctxbar-path" title={path}>
          {path}
        </span>
      </div>
      <div className="ctxbar__right">
        <span className="state" data-testid="ctxbar-state" data-status={status}>
          <i className="state__dot" aria-hidden="true" />
          {status ? STATE_TEXT[status] : ''}
        </span>
        <span className="ctxbar__vsep" aria-hidden="true" />
        <WindowControls />
      </div>
    </div>
  )
}
