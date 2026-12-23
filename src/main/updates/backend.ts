/**
 * 主进程更新服务依赖的抽象后端。真实 electron-updater 与测试假后端实现同一接口；
 * 本文件不 import electron，便于 Node 单测直接驱动状态机。
 */
export type UpdateCheckOutcome =
  | { kind: 'available'; version: string }
  | { kind: 'not-available' }

export interface UpdateBackend {
  /** 只查询不下载；发现更高正式版返回 available，否则 not-available。失败时 reject。 */
  checkForUpdates(): Promise<UpdateCheckOutcome>
}
