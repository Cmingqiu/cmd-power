import { useEffect, useRef, useState } from 'react'
import type { DragEvent as ReactDragEvent, MouseEvent as ReactMouseEvent } from 'react'
import type { UiSize } from '../../../shared/ipc'
import { computeWindow } from '../virtual-window'
import type { SelectGesture } from './selection'
import type { TreeEntry } from './source'
import {
  TREE_INDENT,
  TREE_PADDING_LEFT,
  treeBranchForRow,
  treeBranchMode,
  treeGuidesForRow,
  treeRowHeight,
  type TreeBranchMode,
} from './tree-guides'

const OVERSCAN = 6

/** 展平后的一行：目录态由 FilesPane 提供，树视图只负责画。 */
export type TreeRow = {
  entry: TreeEntry
  depth: number
}

type Props = {
  /** 展平后的可见行（已按展开态与隐藏文件开关过滤）；树视图不重算，可安全虚拟滚动 20000 行。 */
  rows: readonly TreeRow[]
  /** 已展开的目录绝对路径；只用于决定图标朝向与 aria-expanded。 */
  expanded: ReadonlySet<string>
  /** 已选条目路径集合：每行据此决定是否高亮与 aria-selected。 */
  selectedPaths: ReadonlySet<string>
  /** 终端 cwd：行上额外给一个定位态，不改变选中。 */
  cwdPath?: string
  loadingPaths: ReadonlySet<string>
  errorPaths: ReadonlyMap<string, string>
  uiSize: UiSize
  /** 拖拽上传的可达性；false 时不拦截 drop，避免本地源出现假上传。 */
  acceptsDrop: boolean
  onActivate(entry: TreeEntry): void
  onOpenFile(entry: TreeEntry): void
  /** 修饰键已归类：普通单击回到单选，Ctrl 切换，Shift 用可见行序扩展（替换）范围。 */
  onSelect(entry: TreeEntry, gesture: SelectGesture): void
  /** 左键点树内空白处：清空选择集合与锚点。 */
  onClearSelection(): void
  onContextMenu(entry: TreeEntry | undefined, x: number, y: number): void
  onDrop(files: File[], target: TreeEntry | undefined): void
}

/**
 * 目录树视图：虚拟滚动 + 展开态图标 + 选中/定位态 + 右键菜单与拖拽入口。
 * 不认识数据来源 —— 行内容、加载态、错误态都由 FilesPane 决定，这里只管渲染与交互。
 */
export default function TreeView(props: Props) {
  const [scrollTop, setScrollTop] = useState(0)
  const [viewportHeight, setViewportHeight] = useState(360)
  const listRef = useRef<HTMLDivElement>(null)
  const rowHeight = treeRowHeight(props.uiSize)

  useEffect(() => {
    const element = listRef.current
    if (!element) return
    const observer = new ResizeObserver(() => setViewportHeight(element.clientHeight))
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const { first, last } = computeWindow({
    rowCount: props.rows.length,
    scrollTop,
    viewportHeight,
    rowHeight,
    overscan: OVERSCAN,
  })

  const handleDrop = (event: ReactDragEvent<HTMLDivElement>): void => {
    event.preventDefault()
    if (!props.acceptsDrop) return
    props.onDrop(Array.from(event.dataTransfer.files), undefined)
  }

  return (
    <div
      className="file-tree"
      role="tree"
      aria-multiselectable="true"
      data-testid="files-tree"
      ref={listRef}
      onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
      onClick={(event) => {
        // 行内的点击有自己的处理；只有落在空白处的点击才清空选择。
        if (event.target instanceof Element && event.target.closest('[role="treeitem"]')) return
        props.onClearSelection()
      }}
      onContextMenu={(event) => {
        event.preventDefault()
        props.onContextMenu(undefined, event.clientX, event.clientY)
      }}
      // 只有能接上传的源才在空白处拦截拖拽；否则浏览器的默认行为（无动作）照旧。
      onDragOver={(event) => {
        if (props.acceptsDrop) event.preventDefault()
      }}
      onDrop={handleDrop}
    >
      <div style={{ height: props.rows.length * rowHeight, position: 'relative' }}>
        {props.rows.slice(first, last).map(({ entry, depth }, index) => {
          const absoluteIndex = first + index
          const nextRow = props.rows[absoluteIndex + 1]
          return (
            <div
              key={entry.path}
              role="treeitem"
              aria-expanded={entry.type === 'dir' ? props.expanded.has(entry.path) : undefined}
              aria-selected={props.selectedPaths.has(entry.path)}
              style={{ position: 'absolute', top: absoluteIndex * rowHeight, left: 0, right: 0, height: rowHeight }}
            >
              <TreeRowButton
                entry={entry}
                depth={depth}
                expanded={props.expanded.has(entry.path)}
                selected={props.selectedPaths.has(entry.path)}
                isCwd={props.cwdPath === entry.path}
                loading={props.loadingPaths.has(entry.path)}
                error={props.errorPaths.get(entry.path)}
                uiSize={props.uiSize}
                hasVisibleDescendants={nextRow !== undefined && nextRow.depth > depth}
                branchMode={treeBranchMode(depth, entry.type === 'dir', nextRow?.depth)}
                acceptsDrop={props.acceptsDrop}
                onActivate={props.onActivate}
                onOpenFile={props.onOpenFile}
                onSelect={props.onSelect}
                onContextMenu={props.onContextMenu}
                onDrop={props.onDrop}
              />
            </div>
          )
        })}
      </div>
    </div>
  )
}

type RowProps = {
  entry: TreeEntry
  depth: number
  expanded: boolean
  selected: boolean
  isCwd: boolean
  loading: boolean
  error?: string
  uiSize: UiSize
  hasVisibleDescendants: boolean
  branchMode: TreeBranchMode
  acceptsDrop: boolean
  onActivate(entry: TreeEntry): void
  onOpenFile(entry: TreeEntry): void
  onSelect(entry: TreeEntry, gesture: SelectGesture): void
  onContextMenu(entry: TreeEntry | undefined, x: number, y: number): void
  onDrop(files: File[], target: TreeEntry | undefined): void
}

/** 单行：目录/文件/其它三种线性图标 + 名称 + 大小 + 加载与错误提示。 */
function TreeRowButton(props: RowProps) {
  const { entry, depth, uiSize } = props
  const isDir = entry.type === 'dir'
  const guides = treeGuidesForRow(depth, uiSize, props.hasVisibleDescendants)
  const branch = props.branchMode === 'none' ? undefined : treeBranchForRow(depth, uiSize)
  return (
    <button
      type="button"
      className={`file-row file-row--${entry.type}${props.selected ? ' file-row--selected' : ''}${
        props.isCwd ? ' file-row--cwd' : ''
      }`}
      data-testid={`tree-row-${entry.path}`}
      style={{ paddingLeft: TREE_PADDING_LEFT + depth * TREE_INDENT }}
      title={entry.path}
      onClick={(event) => {
        const gesture: SelectGesture = event.ctrlKey ? 'toggle' : event.shiftKey ? 'range' : 'single'
        props.onSelect(entry, gesture)
        // 普通单击目录仍展开/收起；Ctrl/Shift 只参与选择，不改展开态。
        if (isDir && gesture === 'single') props.onActivate(entry)
      }}
      onContextMenu={(event: ReactMouseEvent<HTMLButtonElement>) => {
        event.preventDefault()
        event.stopPropagation()
        props.onContextMenu(entry, event.clientX, event.clientY)
      }}
      onDoubleClick={(event) => {
        if (entry.type !== 'file') return
        event.preventDefault()
        props.onOpenFile(entry)
      }}
      onDragOver={(event) => {
        if (!props.acceptsDrop) return
        event.preventDefault()
      }}
      onDrop={(event) => {
        event.preventDefault()
        event.stopPropagation()
        if (!props.acceptsDrop) return
        props.onDrop(Array.from(event.dataTransfer.files), entry)
      }}
    >
      {guides.map((guide, level) => {
        if (props.branchMode === 'elbow' && level === depth - 1) return null
        return (
          <span
            key={level}
            className="file-row__guide file-row__guide--vertical"
            data-guide-level={level}
            aria-hidden="true"
            style={{ left: guide.left, top: guide.top, bottom: 0 }}
          />
        )
      })}
      {branch && props.branchMode === 'plain' && (
        <span
          className="file-row__guide file-row__guide--horizontal"
          aria-hidden="true"
          style={{ left: branch.left, top: branch.top, width: branch.width }}
        />
      )}
      {branch && props.branchMode === 'elbow' && (
        <span
          className="file-row__guide file-row__guide--elbow"
          data-guide-level={depth - 1}
          aria-hidden="true"
          style={{ left: branch.left, top: 0, width: branch.width, height: branch.top + 1 }}
        />
      )}
      <span className="file-row__caret" aria-hidden="true">
        {isDir && (
          <svg viewBox="0 0 24 24" focusable="false" className={props.expanded ? 'is-open' : undefined}>
            <path d="M9 5l7 7-7 7" />
          </svg>
        )}
      </span>
      <span className="file-row__icon" aria-hidden="true">
        {isDir ? <FolderIcon /> : entry.type === 'other' ? <LinkIcon /> : <FileIcon />}
      </span>
      <span className="file-row__name">{entry.name}</span>
      {entry.git && (
        <span className="file-row__git" data-testid={`git-mark-${entry.path}`}>
          {entry.git}
        </span>
      )}
      {props.loading && <span className="file-row__note">…</span>}
      {props.error && (
        <span className="file-row__note file-row__note--error" title={props.error}>
          无权限或不可读
        </span>
      )}
      {entry.type === 'file' && entry.size !== undefined && (
        <span className="file-row__size">{formatSize(entry.size)}</span>
      )}
    </button>
  )
}

export function FolderIcon() {
  return (
    <svg viewBox="0 0 24 24" focusable="false">
      <path d="M3 7.5a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
    </svg>
  )
}

export function FileIcon() {
  return (
    <svg viewBox="0 0 24 24" focusable="false">
      <path d="M13 3.5H7a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9.5z" />
      <path d="M13 3.5v6h6" />
    </svg>
  )
}

export function LinkIcon() {
  return (
    <svg viewBox="0 0 24 24" focusable="false">
      <path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1" />
      <path d="M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1" />
    </svg>
  )
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}
