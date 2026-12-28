import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'

let userData: string

test.beforeAll(async () => {
  userData = await mkdtemp(join(tmpdir(), 'cmdpower-security-'))
})

test.afterAll(async () => {
  await rm(userData, { recursive: true, force: true })
})

test('渲染进程没有 Node 能力，页面被 CSP 限制在自身来源', async () => {
  test.setTimeout(120_000)
  const app = await electron.launch({
    args: ['.'],
    env: {
      ...process.env,
      CMDPOWER_USER_DATA: userData,
      CMDPOWER_NO_WEBGL: '1',
      USERPROFILE: userData,
      HOME: userData,
    },
  })

  try {
    const page = await app.firstWindow()

    const globals = await page.evaluate(() => ({
      require: typeof (globalThis as { require?: unknown }).require,
      process: typeof (globalThis as { process?: unknown }).process,
      module: typeof (globalThis as { module?: unknown }).module,
      ipcRenderer: typeof (window as unknown as { ipcRenderer?: unknown }).ipcRenderer,
      bridge: typeof window.cmdpower,
      bridgeKeys: Object.keys(window.cmdpower).sort(),
    }))

    expect(globals.require).toBe('undefined')
    expect(globals.process).toBe('undefined')
    expect(globals.module).toBe('undefined')
    expect(globals.ipcRenderer).toBe('undefined')
    expect(globals.bridge).toBe('object')
    // preload 只暴露白名单方法，没有 ipcRenderer / send / on 之类的通用通道。
    // 顶层键与 preload 的 api 精确对齐：新增能力必须在这里登记，避免无意暴露通用 IPC。
    expect(globals.bridgeKeys).toEqual([
      'addHost',
      'answerHostKey',
      'cancelSessionTransfers',
      'cancelTransfer',
      'checkConflicts',
      'clearHistory',
      'clearHistoryForHost',
      'closeSession',
      'download',
      'getAppInfo',
      'getPathForFile',
      'getSessionState',
      'getSettings',
      'git',
      'hasActiveTransfers',
      'homeDir',
      'listDir',
      'listHistory',
      'listHosts',
      'listKnownHosts',
      'localFs',
      'metrics',
      'mkdir',
      'onHostKeyPrompt',
      'onSessionCwd',
      'onTransferProgress',
      'openLocalSession',
      'openSession',
      'pickDownloadDir',
      'pickUploadFiles',
      'pickUploadFolders',
      'readClipboard',
      'readDocument',
      'recordHistory',
      'remove',
      'removeHost',
      'removeKnownHost',
      'rename',
      'saveSessionState',
      'saveText',
      'setHostAlias',
      'updateSettings',
      'updates',
      'upload',
      'uploadBytes',
      'window',
      'writeClipboard',
    ])
    expect(globals.bridgeKeys).not.toEqual(expect.arrayContaining(['ipcRenderer', 'send', 'invoke']))

    // 新增命名空间同样只暴露白名单方法（localFs / git / metrics / updates / window）。
    const namespaces = await page.evaluate(() => ({
      localFs: Object.keys(window.cmdpower.localFs).sort(),
      git: Object.keys(window.cmdpower.git).sort(),
      metrics: Object.keys(window.cmdpower.metrics).sort(),
      updates: Object.keys(window.cmdpower.updates).sort(),
      window: Object.keys(window.cmdpower.window).sort(),
    }))
    expect(namespaces).toEqual({
      localFs: ['homeDir', 'listDir', 'mkdir', 'readDocument', 'remove', 'rename', 'saveText', 'writeFile'],
      git: ['status'],
      metrics: ['onUpdate', 'setTarget'],
      updates: [
        'cancelCountdown',
        'check',
        'confirm',
        'confirmSafety',
        'getState',
        'installReady',
        'later',
        'onState',
        'retry',
        'setBlockers',
      ],
      window: ['close', 'isMaximized', 'minimize', 'onMaximized', 'toggleMaximize'],
    })

    // 生产环境由主进程注入 CSP：任意外部地址的请求必须被 connect-src 拦下。
    const violation = await page.evaluate(
      () =>
        new Promise<string>((resolve) => {
          document.addEventListener('securitypolicyviolation', (event) => resolve(event.violatedDirective), {
            once: true,
          })
          setTimeout(() => resolve('none'), 2000)
          void fetch('http://127.0.0.1:1/forbidden').catch(() => {})
        }),
    )
    expect(violation).toBe('connect-src')

    // index.html 的 meta 允许 data: 图片，主进程注入的 CSP 不允许 —— 这条只可能来自响应头注入。
    const imgViolation = await page.evaluate(
      () =>
        new Promise<string>((resolve) => {
          document.addEventListener('securitypolicyviolation', (event) => resolve(event.violatedDirective), {
            once: true,
          })
          setTimeout(() => resolve('none'), 2000)
          const image = new Image()
          image.src = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
        }),
    )
    expect(imgViolation).toBe('img-src')

    // 新增文件文档通道仍走参数校验，不暴露任意调用能力。
    const invalidRead = await page.evaluate(() => window.cmdpower.readDocument('', ''))
    expect(invalidRead).toEqual({ ok: false, code: 'E_BAD_INPUT', message: '参数不合法' })
    const invalidLocalRead = await page.evaluate(() => window.cmdpower.localFs.readDocument(''))
    expect(invalidLocalRead).toEqual({ ok: false, code: 'E_BAD_INPUT', message: '参数不合法' })
    const invalidSave = await page.evaluate(() =>
      window.cmdpower.saveText({ sessionId: '', path: '', text: 'x', format: { bom: false, eol: 'lf' } }),
    )
    expect(invalidSave).toEqual({ ok: false, code: 'E_BAD_INPUT', message: '参数不合法' })
    const oversizedSave = await page.evaluate(() =>
      window.cmdpower.saveText({
        sessionId: 'not-a-session',
        path: '/x',
        text: 'a'.repeat(1024 * 1024 + 1),
        format: { bom: false, eol: 'lf' },
      }),
    )
    expect(oversizedSave).toMatchObject({ ok: false, code: 'E_DOCUMENT_TOO_LARGE' })
  } finally {
    await app.close()
  }
})
