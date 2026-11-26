import type { CmdpowerApi } from '../../preload'

declare global {
  interface Window {
    cmdpower: CmdpowerApi
  }
}

export {}
