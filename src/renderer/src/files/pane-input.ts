import type { Tab } from '../tabs'
import { relativeTo } from './path'
import { createRemoteSource, type FileSource, type GitMark, type TreeEntry } from './source'

/** 活动标签对应的面板参数：SFTP 只服务 SSH 会话。 */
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
      kind: 'hidden'
      /** 面板仍挂载（保留浏览状态）但整块不可见：本地标签下就是这样。 */
      reason: 'local'
    }

/**
 * 按活动标签决定面板数据源。
 * 本地标签暂时没有 localfs 适配器（Task 13），面板仍挂载但不显示 ——
 * 与改造前「本地标签下隐藏面板」的行为一致，切回 SSH 时展开链与暂停跟随都还在。
 *
 * `sourceId` 是面板实例可复用的会话 id（活动标签重连时可能来自同主机其它标签），
 * 它与会话一起进数据源令牌：换会话即换数据源，旧结果不再回写。
 */
export function paneInputFor(tab: Tab | undefined, sourceId: string | undefined): PaneInput {
  if (!tab || tab.kind !== 'ssh') return { kind: 'hidden', reason: 'local' }
  return {
    kind: 'remote',
    title: tab.title,
    source: createRemoteSource({ sessionId: sourceId }),
    cwd: tab.cwd,
  }
}

/** 按 git 变更表查单条目的标记：键是相对根的 POSIX 路径，根之外的条目不参与。 */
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
