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
  /**
   * 当前路径所属仓库的分支名；null/undefined（非仓库、git 不可用、查询失败）时整块不渲染。
   * 数据来自 useGitStatus，由 App 接线传入。
   */
  branch?: string | null
}

/**
 * 上下文栏：会话名、路径、分支、连接状态。与终端同底色、无下边框，属于终端区而不是标题栏；
 * 最右端是自绘窗口三键。
 */
export default function ContextBar({ tab, branch }: Props) {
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
        {branch && (
          <span className="ctxbar__branch" data-testid="ctxbar-branch" title={`git 分支 ${branch}`}>
            <BranchIcon />
            <span className="ctxbar__branch-name">{branch}</span>
          </span>
        )}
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

/** 与设计稿 i-branch 同形：两个提交点 + 一条分支线。 */
function BranchIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <circle cx="6.5" cy="6" r="2.6" />
      <circle cx="6.5" cy="18" r="2.6" />
      <circle cx="17.5" cy="9.5" r="2.6" />
      <path d="M6.5 8.6v6.8M17.5 12.1c0 3.4-3 3.2-6 4.2-2 .7-3 .9-3 1" />
    </svg>
  )
}
