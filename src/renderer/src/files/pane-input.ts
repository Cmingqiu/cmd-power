import type { Tab } from '../tabs'
import { relativeTo } from './path'
import { createRemoteSource, type FileSource, type GitMark, type TreeEntry } from './source'
import { createLocalSource } from './source-local'

/** 面板数据源：远端（SSH）、本地（本机目录），或「挂载但隐藏」。 */
export type PaneInput =
  | {
      kind: 'remote'
      /** 项目名：头部左侧显示。 */
      title: string
      source: FileSource
      /** 活动标签的 OSC 7 目录，用于跟随。 */
      cwd?: string
    }
  | {
      kind: 'local'
      /** 项目名：头部左侧显示。 */
      title: string
      source: FileSource
      /** 本地 shell 不上报 OSC 7，跟随永远不可用；保留字段与远端同形。 */
      cwd?: string
    }
  | {
      kind: 'hidden'
      /** 面板仍挂载（保留浏览状态）但整块不可见：无活动会话，或本地根还没解析出来。 */
      reason: 'no-session' | 'local-root-pending'
    }

/**
 * 按活动标签决定面板数据源。
 *
 * 本地根是异步解析的（`resolveLocalRoot`），因此调用方要把结果传进来；还没拿到时返回 hidden，
 * 面板实例仍挂载但不显示，根一到就换成 local，浏览状态不必重建。
 *
 * `sourceId` 是面板实例可复用的会话 id（活动标签重连时可能来自同主机其它标签），
 * 它与会话一起进数据源令牌：换会话即换数据源，旧结果不再回写。
 */
export function paneInputFor(tab: Tab | undefined, sourceId: string | undefined, localRoot?: string): PaneInput {
  if (!tab) return { kind: 'hidden', reason: 'no-session' }
  if (tab.kind === 'local') {
    if (!localRoot) return { kind: 'hidden', reason: 'local-root-pending' }
    return {
      kind: 'local',
      title: tab.title,
      source: createLocalSource({ root: localRoot }),
      cwd: tab.cwd,
    }
  }
  return {
    kind: 'remote',
    title: tab.title,
    source: createRemoteSource({ sessionId: sourceId }),
    cwd: tab.cwd,
  }
}

/** 按 git 变更表查单条目的标记：键是相对面板根的 POSIX 路径（主进程已换算），根之外的条目不参与。 */
export function gitMarkOf(
  entry: TreeEntry,
  changes: Readonly<Record<string, GitMark>>,
  root: string,
): GitMark | undefined {
  return changes[relativeTo(entry.path, root)]
}

/**
 * 按 git 变更表给条目列表挂上标记（`GitStatusDto.changes` 从主进程来，Task 14 接入）。
 * 没有变更表时原样返回，调用方不必分支。
 */
export function withGitMarks(
  entries: readonly TreeEntry[],
  changes: Readonly<Record<string, GitMark>> | null | undefined,
  root: string,
): TreeEntry[] {
  if (!changes) return [...entries]
  return entries.map((entry) => {
    const mark = gitMarkOf(entry, changes, root)
    return mark ? { ...entry, git: mark } : entry
  })
}
