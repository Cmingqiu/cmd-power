import type { CSSProperties, ReactNode, Ref } from 'react'

type Props = {
  /** 顶栏：T6 引入上下文栏之前仍是旧的 titlebar。 */
  header: ReactNode
  /** 会话栏插槽：外壳只管布局，不持有会话状态。 */
  rail: ReactNode
  /** 工作区上方的错误条等条带。 */
  banner?: ReactNode
  /** 状态栏插槽：T6 之前没有内容，空插槽不占高度。 */
  statusbar?: ReactNode
  /** 工作区宽度观察者需要拿到 `main.workspace` 本身。 */
  workspaceRef?: Ref<HTMLElement>
  /** 文件面板列宽由 App 计算，外壳只负责挂上。 */
  workspaceStyle?: CSSProperties
  children: ReactNode
}

/** 窗口外壳：顶栏 + 会话栏 + 工作区 + 状态栏，后续任务只替换各插槽的内容。 */
export default function AppShell({
  header,
  rail,
  banner,
  statusbar,
  workspaceRef,
  workspaceStyle,
  children,
}: Props) {
  return (
    <div className="shell">
      {header}
      <div className="shell__body">
        {rail}
        <div className="shell__main">
          {banner}
          <main ref={workspaceRef} className="workspace" style={workspaceStyle}>
            {children}
          </main>
        </div>
      </div>
      <footer className="shell__statusbar">{statusbar}</footer>
    </div>
  )
}
