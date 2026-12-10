import type { CSSProperties, ReactNode, Ref } from 'react'

type Props = {
  /** 上下文栏：终端列自己的第一行，不是标题栏。 */
  contextbar: ReactNode
  /** 会话栏插槽：外壳只管布局，不持有会话状态。 */
  rail: ReactNode
  /** 工作区上方的错误条等条带。 */
  banner?: ReactNode
  /** 状态栏插槽：横贯整窗，位于三栏之下。 */
  statusbar?: ReactNode
  /** 工作区宽度观察者需要拿到 `main.workspace` 本身。 */
  workspaceRef?: Ref<HTMLElement>
  /** 文件面板列宽由 App 计算，外壳只负责挂上。 */
  workspaceStyle?: CSSProperties
  children: ReactNode
}

/** 窗口外壳：会话栏 + 终端/文件工作区 + 状态栏，上下文栏属于工作区里终端列的第一行。 */
export default function AppShell({
  contextbar,
  rail,
  banner,
  statusbar,
  workspaceRef,
  workspaceStyle,
  children,
}: Props) {
  return (
    <div className="shell">
      <div className="shell__body">
        {rail}
        <div className="shell__main">
          {banner}
          <main ref={workspaceRef} className="workspace" style={workspaceStyle}>
            {contextbar}
            {children}
          </main>
        </div>
      </div>
      {/* 状态栏自己渲染 `<footer>`，外壳只提供横贯整窗的插槽，避免 footer 套 footer。 */}
      <div className="shell__statusbar">{statusbar}</div>
    </div>
  )
}
