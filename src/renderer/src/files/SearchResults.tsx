import { relativeTo } from './path'
import type { TreeEntry } from './source'
import { FileIcon, FolderIcon, LinkIcon } from './TreeView'

type Props = {
  /** 面板根：命中行显示相对根的路径，同名文件才分得清。 */
  root: string
  entries: readonly TreeEntry[]
  /** 树里保留的选择集合；命中行与其中路径相同时仍显示选中样式。 */
  selectedPaths: ReadonlySet<string>
  onSelect(entry: TreeEntry): void
  /** 单击即「打开」：目录进入它、文件展开父链并选中，由 FilesPane 决定。 */
  onActivate(entry: TreeEntry): void
}

/** 搜索结果：扁平列表复用树行样式，不参与虚拟滚动（结果上限 500 条）。 */
export default function SearchResults(props: Props) {
  return (
    <div className="file-search" data-testid="files-search-results">
      {props.entries.map((entry) => (
        <button
          key={entry.path}
          type="button"
          className={`file-row file-row--${entry.type}${props.selectedPaths.has(entry.path) ? ' file-row--selected' : ''}`}
          data-testid={`search-row-${entry.path}`}
          title={entry.path}
          onClick={() => {
            props.onSelect(entry)
            props.onActivate(entry)
          }}
        >
          <span className="file-row__caret" aria-hidden="true" />
          <span className="file-row__icon" aria-hidden="true">
            {entry.type === 'dir' ? <FolderIcon /> : entry.type === 'other' ? <LinkIcon /> : <FileIcon />}
          </span>
          <span className="file-row__name">{relativeTo(entry.path, props.root) || entry.name}</span>
          {entry.type === 'dir' && <span className="file-row__note">目录</span>}
        </button>
      ))}
    </div>
  )
}
