import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const PANE = {
  plugin: 'prompt-anchors',
  component: 'Pane',
  requestId: 'prompt-anchors',
  props: {
    title: '输入历史',
    isFocused: false,
    bodyColumns: 40,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 20 },
    view: {},
  },
} as const

test('一小时内的输入在行尾显示相对时间，更早的不显示', async ($, on) => {
  mock.clock(on)
  const now = Date.now()
  const PRESET: { id: string; text: string; at: number }[] = [
    { id: 'm1', text: '刚刚的输入', at: now - 10_000 },
    { id: 'm2', text: '几分钟前', at: now - 5 * 60_000 },
    { id: 'm3', text: '一小时之前', at: now - 61 * 60_000 },
    { id: 'm4', text: '未知时间', at: 0 },
  ]
  // 预置带时间的条目：拦截 entries 写入，保留引擎的 shape 封装、替换内层列表
  // （写入仍经引擎落账）。必须在测试对 $ 的第一次调用前注册。
  on('state.set', ($, e, next) => {
    if (e.plugin === 'prompt-anchors' && e.key === 'entries') {
      const payload = e.value as { shape?: string; value?: unknown }
      if (payload && typeof payload === 'object' && payload.shape === 'entries-3') {
        return next({ ...e, value: { ...payload, value: PRESET } })
      }
    }
    return next(e)
  })
  on('session.messages', () => ({
    value: [{ role: 'user', uuid: 'seed', text: '种子输入', toolUses: [] }],
  }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('ui.open', () => ({ value: { isPlaced: false, reason: 'test' } }))
  on('ui.scroll', () => ({}))
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  // 数据落账与重绘跨过异步边界：像 resume.test 一样等几拍让它收敛。
  let ready = false
  for (let i = 0; i < 20 && !ready; i += 1) {
    ready = (await ui.find({ type: 'Text', text: /一小时之前/ })) !== undefined
    if (!ready) await mock.clock(on).settle()
  }
  expect(ready).toBe(true)
  // 正文照常显示。
  expect(await ui.find({ type: 'Text', text: /刚刚的输入/ })).toBeDefined()
  // 时间是独立的行尾标签：刚刚（<60s）、5m（<60min）。
  expect(await ui.find({ type: 'Text', text: /刚刚/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /5m/ })).toBeDefined()
  // 61 分钟和未知时间（at=0）都不产生 Nm 标签，只有“几分钟前”那一条有。
  expect(await ui.findAll({ type: 'Text', text: /^\s*\d+m$/ })).toHaveLength(1)
  await ui.unmount()
})

/** 历史消息的最小形状（与 $.session.messages 的 ranged read 行一致）。 */
type TestMessage = { role: 'user'; uuid: string; text: string; toolUses: [] }

/**
 * 预置渲染数据：mock 会话历史并真实跑一遍 session.start。
 *
 * 直接 mock state.get 注入的值会被 shape 校验拒绝（渲染退回空态），
 * 所以走真实写入通路：session.start 触发 seedFromHistory 把历史写进 entries
 * （shape 标签由运行时打），渲染时读到的就是这批数据。
 * 注意：seed 不携带时间，写出的条目 at 均为 0（未知），不显示时间标签。
 */
async function presetHistory(
  $: { session: { start: (input: Record<string, unknown>) => Promise<unknown> } },
  on: On,
  messages: TestMessage[],
): Promise<void> {
  mock.clock(on)
  on('session.messages', () => ({ value: messages }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('ui.open', () => ({ value: { isPlaced: false, reason: 'test' } }))
  on('ui.scroll', () => ({}))
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
}

test('空列表在每种 surface 上都显示提示', async ($, on) => {
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })

    const empty = await ui.find({ type: 'Text', text: /还没有输入/ })
    // 新文案顺带说明面板用途，帮助新用户理解。
    expect(empty?.text).toMatch(/还没有输入。在主对话发消息后/)
    await ui.unmount()
  }
})

test('旧版本存下的值会被 shape 丢弃', async ($, on) => {
  // 没有 shape 标签的值（更早版本），按初始值处理。
  on('state.get', () => ({
    value: { value: [{ id: 'old', text: '旧数据' }], version: 1 },
  }))

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })

  expect((await ui.find({ type: 'Text', text: /还没有输入/ }))?.text).toMatch(/还没有输入。/)
  await ui.unmount()
})

test('entries-1 旧契约的值也会被丢弃', async ($, on) => {
  // entries-2 升版后，没有新 shape 标签的旧值一律按初始值处理。
  on('state.get', () => ({
    value: {
      shape: 'entries-1',
      value: [{ id: 'm1', text: '旧契约数据' }],
      version: 1,
    },
  }))

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })

  expect((await ui.find({ type: 'Text', text: /旧契约数据/ }))).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: /还没有输入/ }))).toBeDefined()
  await ui.unmount()
})

test('补历史的条目时间未知，不产生行尾时间标签', async ($, on) => {
  await presetHistory($, on, [
    { role: 'user', uuid: 'h1', text: '第一条历史输入', toolUses: [] },
    { role: 'user', uuid: 'h2', text: '第二条历史输入', toolUses: [] },
  ])

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  // 正文照常显示。
  expect(await ui.find({ type: 'Text', text: /第一条历史输入/ })).toBeDefined()
  // at=0（未知）不产生时间标签：行内只有序号和正文两个 Text。
  expect(await ui.findAll({ type: 'Text', text: /^刚刚$/ })).toHaveLength(0)
  expect(await ui.findAll({ type: 'Text', text: /^\d+m$/ })).toHaveLength(0)
  await ui.unmount()
})


test('序号按总条数自适应宽度，且比正文弱化', async ($, on) => {
  // 12 条：序号占 2 列。
  const many = Array.from({ length: 12 }, (_, i) => ({
    role: 'user' as const,
    uuid: `h${i + 1}`,
    text: `输入${i + 1}`,
    toolUses: [] as [],
  }))
  await presetHistory($, on, many)

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  // 每行两个 Text：序号（dim）+ 正文。序号带 ". " 分隔符，宽度 = String(总条数).length + 2。
  const indexes = await ui.findAll({ type: 'Text', text: /^ *\d+\. $/ })
  expect(indexes).toHaveLength(12)
  for (const idx of indexes) expect(idx.text).toHaveLength(4)
  expect(indexes[0]!.text).toBe(' 1. ')
  expect(indexes[11]!.text).toBe('12. ')
  // 最新一条的序号不弱化（无 dimColor），其余弱化。
  expect(indexes[11]!.props.dimColor).toBeFalsy()
  expect(indexes[0]!.props.dimColor).toBe(true)
  await ui.unmount()
})

test('长输入只占一行，且悬停不再画详情卡', async ($, on) => {
  const long = '这是一个很长的输入'.repeat(20)
  await presetHistory($, on, [{ role: 'user', uuid: 'h1', text: long, toolUses: [] }])

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  // 一条输入占一行、由两个 Text 组成（序号 + 正文）；加上工具行的两个
  // （总数 + 回底按钮），总共 4 个；旧版的悬停卡会多出元素。
  const texts = await ui.findAll({ type: 'Text' })
  expect(texts).toHaveLength(4)
  const body = texts.find(one => one.text.includes('…'))!
  expect(body).toBeDefined()
  // 序号占 1 列加 1 个空格，正文补齐到行宽：两个 Text 的宽度之和就是整行。
  const total =
    displayWidth(texts.find(one => /^1\. $/.test(one.text))!.text) + displayWidth(body.text)
  expect(total).toBeLessThanOrEqual(PANE.props.bodyColumns)
  // 截断落在宽字符边界时省略号后可能补空格，所以去掉尾随空格再断言。
  expect(body.text.trimEnd().endsWith('…')).toBe(true)

  const boxes = await ui.findAll({ type: 'Box' })
  expect(boxes.every(box => box.props.position !== 'absolute')).toBe(true)

  await ui.unmount()
})

/** 终端列宽：东亚宽字符占 2 列。用于确认截断后的整行放得下。 */
function displayWidth(text: string): number {
  let width = 0
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0
    const wide =
      (code >= 0x1100 && code <= 0x115f) ||
      (code >= 0x2e80 && code <= 0xa4cf) ||
      (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe10 && code <= 0xfe19) ||
      (code >= 0xfe30 && code <= 0xfe6f) ||
      (code >= 0xff00 && code <= 0xff60) ||
      (code >= 0xffe0 && code <= 0xffe6)
    width += wide ? 2 : 1
  }
  return width
}

test('非空时顶部显示总数与回底按钮', async ($, on) => {
  await presetHistory($, on, [
    { role: 'user', uuid: 'h1', text: '第一条', toolUses: [] },
    { role: 'user', uuid: 'h2', text: '第二条', toolUses: [] },
    { role: 'user', uuid: 'h3', text: '第三条', toolUses: [] },
  ])

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  // 工具行：总数 + “↓ 最新”回底按钮。
  expect(await ui.find({ type: 'Text', text: /会话共 3 条/ })).toBeDefined()
  expect(await ui.find({ type: 'Button', text: /最新/ })).toBeDefined()
  // 工具行的两个 Text 加起来不超面板宽（总数靠左、按钮右对齐到行尾）。
  const texts = await ui.findAll({ type: 'Text' })
  const toolbar = texts.filter(one => /会话共 \d+ 条|↓ 最新/.test(one.text))
  expect(toolbar).toHaveLength(2)
  const toolbarWidth = toolbar.reduce((sum, one) => sum + displayWidth(one.text), 0)
  expect(toolbarWidth).toBeLessThanOrEqual(PANE.props.bodyColumns)
  await ui.unmount()
})

test('空列表且不处于补历史时不显示工具行', async ($, on) => {
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  expect(await ui.find({ type: 'Text', text: /会话共 0 条/ })).toBeUndefined()
  await ui.unmount()
})

test('补历史进行中显示读取提示，完成后恢复空态文案', async ($, on) => {
  const clock = mock.clock(on)
  let calls = 0
  let release: () => void = () => {}
  const gate = new Promise<void>(resolve => {
    release = resolve
  })
  // 第一次（session.start 里的 seed）立即返回空；渲染兜底的 seed 挂在 gate 上。
  on('session.messages', () => {
    calls += 1
    if (calls === 1) return { value: [] }
    return gate.then(() => ({ value: [] }))
  })
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('ui.open', () => ({ value: { isPlaced: false, reason: 'test' } }))
  on('ui.scroll', () => ({}))
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  // 渲染兜底触发的 seed 挂起中：面板应显示“正在读取历史…”而非空态文案。
  let reading = false
  for (let i = 0; i < 20 && !reading; i += 1) {
    reading = (await ui.find({ type: 'Text', text: /正在读取历史/ })) !== undefined
    if (!reading) await clock.settle()
  }
  expect(reading).toBe(true)

  // 放行后 seed 完成（仍无数据）：恢复空态引导文案。
  release()
  let empty = false
  for (let i = 0; i < 20 && !empty; i += 1) {
    empty = (await ui.find({ type: 'Text', text: /还没有输入/ })) !== undefined
    if (!empty) await clock.settle()
  }
  expect(empty).toBe(true)
  await ui.unmount()
})

test('时间标签与正文之间至少隔两列，整行不超面板宽', async ($, on) => {
  mock.clock(on)
  const now = Date.now()
  const PRESET: { id: string; text: string; at: number }[] = [
    // “刚刚”（4 列宽）和 “5m”（3 列宽）：两种宽度都要保证左侧 ≥2 列间隔。
    { id: 'm1', text: '刚刚的输入', at: now - 10_000 },
    { id: 'm2', text: '几分钟前的输入', at: now - 5 * 60_000 },
  ]
  on('state.set', ($, e, next) => {
    if (e.plugin === 'prompt-anchors' && e.key === 'entries') {
      const payload = e.value as { shape?: string; value?: unknown }
      if (payload && typeof payload === 'object' && payload.shape === 'entries-3') {
        return next({ ...e, value: { ...payload, value: PRESET } })
      }
    }
    return next(e)
  })
  on('session.messages', () => ({
    value: [{ role: 'user', uuid: 'seed', text: '种子输入', toolUses: [] }],
  }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('ui.open', () => ({ value: { isPlaced: false, reason: 'test' } }))
  on('ui.scroll', () => ({}))
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  let ready = false
  for (let i = 0; i < 20 && !ready; i += 1) {
    ready = (await ui.find({ type: 'Text', text: /刚刚的输入/ })) !== undefined
    if (!ready) await mock.clock(on).settle()
  }
  expect(ready).toBe(true)

  // 两个时间标签都带 ≥2 列左间隔：“刚刚”→2 空格，“5m”→3 空格。
  const just = await ui.find({ type: 'Text', text: /^ +刚刚$/ })
  expect(just?.text.startsWith('  ')).toBe(true)
  const mins = await ui.find({ type: 'Text', text: /^ +5m$/ })
  expect(mins?.text.startsWith('  ')).toBe(true)
  await ui.unmount()
})

test('点回底按钮触发滚动且按压链完整不抛', async ($, on) => {
  mock.clock(on)
  // 注意：本版引擎/测试器无法有效 mock 插件侧的 $.ui.scroll（应答值会被
  // hook 链的整数行号校验拒绝，handler 从未真正被调到），所以这里只固化
  // press 侧行为：按钮可触发、onPress 的 promise 链完整走完不抛。
  // 滚动是否真正生效只能在真实环境验证（deny 时面板会 toast 提示原因）。
  on('ui.scroll', () => ({}))
  on('session.messages', () => ({
    value: [
      { role: 'user', uuid: 'h1', text: '第一条', toolUses: [] },
      { role: 'user', uuid: 'h2', text: '第二条', toolUses: [] },
    ],
  }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('ui.open', () => ({ value: { isPlaced: false, reason: 'test' } }))
  on('ui.log', () => ({ value: {} }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  // press 等待 onPress 返回的 promise：成功触发按钮且链条走完不抛。
  const pressResult = await ui.press({ key: 'jump-end' })
  expect(pressResult).toEqual({ element: 'jump-end' })
  await ui.unmount()
})

test('点击跳转后，目标条目带定位高亮', async ($, on) => {
  mock.clock(on)
  on('session.messages', () => ({
    value: [
      { role: 'user', uuid: 'h1', text: '第一条输入', toolUses: [] },
      { role: 'user', uuid: 'h2', text: '第二条输入', toolUses: [] },
    ],
  }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('ui.open', () => ({ value: { isPlaced: false, reason: 'test' } }))
  on('ui.scroll', () => ({}))
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  // 按下第一条的按钮（Button 的 key 是消息 uuid）。
  await ui.press({ key: 'h1' })

  // 目标条目以绿色作为定位标记，其余条目不带。
  const body = await ui.find({ type: 'Text', text: /第一条输入/ })
  expect(body?.props.color).toBe('green')
  const other = await ui.find({ type: 'Text', text: /第二条输入/ })
  expect(other?.props.color).toBeUndefined()
  await ui.unmount()
})

test('会话启动时注册命令、以 30 列打开面板', async ($, on) => {
  let registered = ''
  let openedColumns = 0

  on('command.register', (_, e) => {
    registered = e.name
    return { value: { command: e.name } }
  })
  on('ui.open', (_, e) => {
    openedColumns = e.columns
    return { value: { isPlaced: false, reason: 'test' } }
  })
  on('session.messages', () => ({ value: [] }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  expect(registered).toBe('prompt-history')
  expect(openedColumns).toBe(30)
})
