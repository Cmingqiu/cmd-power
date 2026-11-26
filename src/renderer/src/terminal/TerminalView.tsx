import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import type { TerminalPortMessage } from '../../../shared/ipc'
import { createTerminal, type TerminalBundle } from './xterm'

export type TerminalHandle = {
  attach: (port: MessagePort) => void
  detach: () => void
  getSize: () => { cols: number; rows: number }
  writeNotice: (text: string) => void
}

type Props = {
  onResize: (size: { cols: number; rows: number }) => void
  onRemoteClose: (reason: 'remote-closed' | 'local-closed' | 'connection-lost' | 'exit') => void
}

const TerminalView = forwardRef<TerminalHandle, Props>(function TerminalView({ onResize, onRemoteClose }, ref) {
  const hostRef = useRef<HTMLDivElement>(null)
  const bundleRef = useRef<TerminalBundle | undefined>(undefined)
  const portRef = useRef<MessagePort | undefined>(undefined)
  const sizeHandlers = useRef(onResize)
  sizeHandlers.current = onResize
  const closeHandlers = useRef(onRemoteClose)
  closeHandlers.current = onRemoteClose

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const bundle = createTerminal(host)
    bundleRef.current = bundle
    const { term } = bundle

    // Ctrl+C 双义：有选中复制并消费按键；无选中交给远端（中断）。
    term.attachCustomKeyEventHandler((event) => {
      if (event.type !== 'keydown') return true
      if (event.ctrlKey && !event.shiftKey && event.key.toLowerCase() === 'c' && term.hasSelection()) {
        void navigator.clipboard.writeText(term.getSelection())
        term.clearSelection()
        return false
      }
      if (event.ctrlKey && !event.shiftKey && event.key.toLowerCase() === 'v') {
        void navigator.clipboard.readText().then((text) => {
          if (text) sendInput(text)
        })
        return false
      }
      return true
    })

    const dataSubscription = term.onData((data) => sendInput(data))

    const resizeObserver = new ResizeObserver(() => {
      // 只有尺寸真的会变才 fit：否则 fit 引起的布局变化会再次触发 observer，形成自旋。
      const proposed = bundle.propose()
      if (!proposed) return
      if (proposed.cols === term.cols && proposed.rows === term.rows) return
      bundle.fit()
      const size = { cols: term.cols, rows: term.rows }
      sizeHandlers.current(size)
      const port = portRef.current
      if (port) port.postMessage({ t: 'resize', cols: size.cols, rows: size.rows })
    })
    resizeObserver.observe(host)

    return () => {
      resizeObserver.disconnect()
      dataSubscription.dispose()
      portRef.current?.close()
      portRef.current = undefined
      bundle.dispose()
      bundleRef.current = undefined
    }

    function sendInput(data: string): void {
      const port = portRef.current
      if (!port) {
        console.log('[term] input dropped: no port', data.length)
        return
      }
      const bytes = new TextEncoder().encode(data)
      port.postMessage({ t: 'input', data: bytes.buffer }, [bytes.buffer])
    }
  }, [])

  useImperativeHandle(ref, () => ({
    attach: (port) => {
      const previous = portRef.current
      if (previous) {
        previous.onmessage = null
        previous.close()
      }
      portRef.current = port
      const term = bundleRef.current?.term
      port.onmessage = (event: MessageEvent<TerminalPortMessage>) => {
        const message = event.data
        if (message.t === 'output') {
          term?.write(new Uint8Array(message.data))
          return
        }
        if (message.t === 'error') {
          term?.writeln(`\r\n\x1b[31m连接失败：${message.code} ${message.message}\x1b[0m`)
          return
        }
        if (message.t === 'exit') {
          term?.writeln(`\r\n\x1b[33m远端进程退出（code=${message.code ?? 'null'}）\x1b[0m`)
          closeHandlers.current('exit')
          return
        }
        term?.writeln(`\r\n\x1b[33m会话已关闭：${message.reason}\x1b[0m`)
        closeHandlers.current(message.reason)
      }
      port.start()
      // 调试钩子：自动化测试可以绕开键盘直接验证数据面。
      ;(window as unknown as { __termPort?: MessagePort }).__termPort = port
      const termSize = bundleRef.current?.term
      if (termSize) port.postMessage({ t: 'resize', cols: termSize.cols, rows: termSize.rows })
    },
    detach: () => {
      const port = portRef.current
      if (!port) return
      port.onmessage = null
      port.close()
      portRef.current = undefined
    },
    getSize: () => ({
      cols: bundleRef.current?.term.cols ?? 80,
      rows: bundleRef.current?.term.rows ?? 24,
    }),
    writeNotice: (text) => {
      bundleRef.current?.term.writeln(text)
    },
  }))

  return <div className="terminal-host" ref={hostRef} />
})

export default TerminalView
