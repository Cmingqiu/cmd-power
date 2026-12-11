type Props = {
  /** 展开回完整面板。折叠条本身只保留一个入口，避免在 40px 里塞操作。 */
  onExpand: () => void
}

/**
 * 文件面板折叠后的 40px 窄条：只有展开入口。
 * 与 rail 的窄条同一套语义——折叠不改数据源，面板实例仍挂载，展开后浏览状态不丢。
 */
export default function FilesStrip({ onExpand }: Props) {
  return (
    <aside className="files-strip" data-testid="files-strip" aria-label="已折叠的文件面板">
      <button
        type="button"
        className="files-strip__expand"
        data-testid="files-expand"
        aria-label="展开文件面板"
        title="展开文件面板"
        onClick={onExpand}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <path d="M15 6l-6 6 6 6" />
        </svg>
      </button>
      <span className="files-strip__label" aria-hidden="true">
        文件
      </span>
    </aside>
  )
}
