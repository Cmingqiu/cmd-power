/**
 * 主进程更新服务依赖的抽象后端。真实 electron-updater 与测试假后端实现同一接口；
 * 本文件不 import electron，便于 Node 单测直接驱动状态机。
 */
export type UpdateCheckOutcome =
  | { kind: 'available'; version: string }
  | { kind: 'not-available' }

export type UpdateDownloadedInfo = { version: string; downloadedFile: string }
export type UpdateProgressListener = (percent: number) => void
export type UpdateDownloadedListener = (info: UpdateDownloadedInfo) => void
export type UpdateErrorListener = (error: unknown) => void

export interface UpdateBackend {
  /** 只查询不下载；发现更高正式版返回 available，否则 not-available。失败时 reject。 */
  checkForUpdates(): Promise<UpdateCheckOutcome>
  /**
   * 用户已经授权下载时调用。进度、下载完成与失败通过事件上报；
   * 完成事件缺失时 resolve 也按下载完成处理，拒绝与 error 事件都按下载失败处理。
   */
  downloadUpdate(): Promise<void>
  /** 只在用户明确授权安装后调用；silent 为静默安装，runAfter 为安装后自启。 */
  quitAndInstall(silent: boolean, runAfter: boolean): void
  onProgress(listener: UpdateProgressListener): () => void
  onDownloaded(listener: UpdateDownloadedListener): () => void
  onError(listener: UpdateErrorListener): () => void
}
