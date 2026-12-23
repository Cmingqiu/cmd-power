import type { UpdateBackend } from './backend'

/** 开发/未打包且未启用假后端：不访问网络，查询按空操作返回无新版。 */
export function createNoopUpdateBackend(): UpdateBackend {
  const skip = (): (() => void) => () => {}
  return {
    checkForUpdates: async () => ({ kind: 'not-available' }),
    downloadUpdate: async () => {
      throw new Error('当前版本不支持应用内更新')
    },
    quitAndInstall: () => {},
    onProgress: skip,
    onDownloaded: skip,
    onError: skip,
  }
}
