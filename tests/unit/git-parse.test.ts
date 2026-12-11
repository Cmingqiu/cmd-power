import { describe, expect, it } from 'vitest'
import { parsePorcelainZ } from '../../src/main/git/parse'

describe('parsePorcelainZ', () => {
  it('解析 porcelain -z 的修改/新增/删除/未跟踪/重命名', () => {
    // git 对重命名输出 `R  <目标>\0<源>\0`，实测自 git 2.52。
    const raw = ' M src/a.ts\0A  src/b.ts\0 D src/c.ts\0?? src/d.ts\0R  src/new.ts\0src/old.ts\0'

    expect(parsePorcelainZ(raw)).toEqual({
      'src/a.ts': 'M',
      'src/b.ts': 'A',
      'src/c.ts': 'D',
      'src/d.ts': 'U',
      'src/new.ts': 'R',
    })
  })

  it('空输出返回空对象', () => {
    expect(parsePorcelainZ('')).toEqual({})
  })

  it('多字母组合状态按 工作区 → 索引区 → 未跟踪 → 重命名 的优先级归并成单字符', () => {
    // 同一文件可能同时在索引区与工作区有变化，面板每行只放得下一个字符。
    expect(parsePorcelainZ('AM src/a.ts\0MM src/b.ts\0MD src/c.ts\0')).toEqual({
      'src/a.ts': 'A',
      'src/b.ts': 'M',
      'src/c.ts': 'D',
    })
  })

  it('重命名无论 R 出现在哪一位都取目标路径并吃掉紧随的源路径', () => {
    const raw = 'R  new/a.ts\0old/a.ts\0 R new/b.ts\0old/b.ts\0'

    expect(parsePorcelainZ(raw)).toEqual({ 'new/a.ts': 'R', 'new/b.ts': 'R' })
  })

  it('复制（C）不在 spec 的标记集合里，不产生标记但仍吃掉源路径', () => {
    // 若不跳过来源段，old/c.ts 会被当成下一条的状态码，进一步吃掉后续条目。
    const raw = 'C  new/c.ts\0old/c.ts\0 M src/a.ts\0'

    expect(parsePorcelainZ(raw)).toEqual({ 'src/a.ts': 'M' })
  })

  it('路径反斜杠统一成正斜杠，与面板 TreeEntry.path 对齐', () => {
    expect(parsePorcelainZ(' M src\\a.ts\0R  src\\new.ts\0src\\old.ts\0')).toEqual({
      'src/a.ts': 'M',
      'src/new.ts': 'R',
    })
  })

  it('带空格的路径原样保留', () => {
    expect(parsePorcelainZ(' M my dir/a b.ts\0')).toEqual({ 'my dir/a b.ts': 'M' })
  })

  it('结尾缺 \\0 也能解析，空条目被忽略', () => {
    expect(parsePorcelainZ(' M src/a.ts\0\0')).toEqual({ 'src/a.ts': 'M' })
  })

  it('无法识别的状态码不产生标记', () => {
    // ? 只应出现在第二位，其它组合交给上游隐藏而不是猜一个字母。
    expect(parsePorcelainZ('XY src/a.ts\0')).toEqual({})
  })
})
