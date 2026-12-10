/**
 * 状态栏：横贯整窗、高 28px。右侧内容（Network/CPU/Memory）由 T16 填充；
 * 本任务只保留右对齐的占位容器，左侧不渲染任何内容。
 */
export default function StatusBar() {
  return (
    <footer className="statusbar" data-testid="statusbar">
      <div className="statusbar__right" />
    </footer>
  )
}
