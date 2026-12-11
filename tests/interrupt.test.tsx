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

/** 常规 mock：命令注册、打开面板都放行但不产生副作用；时钟由 mock.clock 提供。 */
function mockSessionShell(on: On): void {
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('ui.open', () => ({ value: { isPlaced: false, reason: 'test' } }))
  on('ui.scroll', () => ({}))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
}

// 用户按 ESC 中断时，宿主会往会话追加一条合成 user 消息（transcript 落盘
// 只有 interruptedMessageId、没有 origin/promptSource 字段），文本是
// "[Request interrupted by user]"。它不是用户敲的内容，不该进输入历史。

test('补历史时整条中断标记不收录，真实输入照常', async ($, on) => {
  mock.clock(on)
  on('session.messages', () => ({
    value: [
      { role: 'user', uuid: 'h1', text: '真实输入', toolUses: [] },
      { role: 'user', uuid: 'h2', text: '[Request interrupted by user]', toolUses: [] },
      { role: 'user', uuid: 'h3', text: '第二条真实输入', toolUses: [] },
    ],
  }))
  mockSessionShell(on)

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /\[Request interrupted/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /真实输入/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /第二条真实输入/ })).toBeDefined()
  // 只收录了两条真实输入。
  expect(await ui.find({ type: 'Text', text: /共 2 条/ })).toBeDefined()
  await ui.unmount()
})

test('中断标记合并真实输入开头时剥掉标记、保留真实输入', async ($, on) => {
  mock.clock(on)
  // 中断后紧跟重新提问时，宿主会把标记和真实输入合并在同一消息里
  // （transcript 里可见 "[Request interrupted by user]\n真实输入" 形态）。
  // 不能整条丢弃（会误杀真实输入），剥掉标记保留剩下的正文。
  on('session.messages', () => ({
    value: [
      {
        role: 'user',
        uuid: 'h1',
        text: '[Request interrupted by user]\n帮我查一下节点收益',
        toolUses: [],
      },
    ],
  }))
  mockSessionShell(on)

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /\[Request interrupted/ })).toBeUndefined()
  const body = await ui.find({ type: 'Text', text: /帮我查一下节点收益/ })
  expect(body).toBeDefined()
  expect(body!.text).not.toContain('Request interrupted')
  await ui.unmount()
})

test('工具审批中断的标记变体同样不收录', async ($, on) => {
  mock.clock(on)
  on('session.messages', () => ({
    value: [
      {
        role: 'user',
        uuid: 'h1',
        text: '[Request interrupted by user for tool use]',
        toolUses: [],
      },
    ],
  }))
  mockSessionShell(on)

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /Request interrupted/ })).toBeUndefined()
  // 整条都是标记：剥完为空，面板保持空态。
  expect(await ui.find({ type: 'Text', text: /还没有输入/ })).toBeDefined()
  await ui.unmount()
})

test('旧状态里已收录的中断标记条目在补历史时被清除', async ($, on) => {
  mock.clock(on)
  const now = Date.now()
  // 旧版本把中断标记当真实输入收进了状态（真实会话里出现过）。
  const PRESET = [
    { id: 'dirty', text: '[Request interrupted by user]', at: now - 60_000 },
    { id: 'keep', text: '正常输入', at: now - 30_000 },
  ]
  // state 预置走真实写入：只在第一次 seed 写入时替换内层列表（保留引擎的
  // shape 封装），模拟"旧版本落账的脏状态"；之后的写入放行——清理逻辑要
  // 面对真实落账的 current 才算数。
  let injected = false
  on('state.set', ($, e, next) => {
    if (
      !injected &&
      e.plugin === 'prompt-anchors' &&
      e.key === 'entries'
    ) {
      const payload = e.value as { shape?: string; value?: unknown }
      if (payload && typeof payload === 'object' && payload.shape === 'entries-3') {
        injected = true
        return next({ ...e, value: { ...payload, value: PRESET } })
      }
    }
    return next(e)
  })
  on('session.messages', () => ({
    value: [{ role: 'user', uuid: 'h1', text: '新输入', toolUses: [] }],
  }))
  mockSessionShell(on)

  // 第一遍 seed：落账脏状态（拦截器注入）。
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  // 第二遍 seed：新版本的补历史面对已落账的脏条目，应顺带清掉。
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /\[Request interrupted/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /正常输入/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /新输入/ })).toBeDefined()
  await ui.unmount()
})

test('实时收录时中断标记消息不记录，合并形态保留真实输入', async ($, on) => {
  mock.clock(on)
  on('session.messages', () => ({ value: [] }))
  mockSessionShell(on)

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  // 整条都是标记的中断消息（运行时经 session.append 到达）。
  await $.session.append({
    door: 'prompt',
    origin: { kind: 'composer' },
    uuid: 'live-int',
    message: {
      type: 'user',
      isMeta: false,
      content: [{ type: 'text', text: '[Request interrupted by user]' }],
    },
  })
  // 标记 + 真实输入合并在一条消息里。
  await $.session.append({
    door: 'prompt',
    origin: { kind: 'composer' },
    uuid: 'live-merge',
    message: {
      type: 'user',
      isMeta: false,
      content: [
        { type: 'text', text: '[Request interrupted by user]' },
        { type: 'text', text: '接着查下一个节点' },
      ],
    },
  })
  // 正常输入不受影响。
  await $.session.append({
    door: 'prompt',
    origin: { kind: 'composer' },
    uuid: 'live-normal',
    message: {
      type: 'user',
      isMeta: false,
      content: [{ type: 'text', text: '正常输入' }],
    },
  })

  expect(await ui.find({ type: 'Text', text: /\[Request interrupted/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /接着查下一个节点/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /正常输入/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /共 2 条/ })).toBeDefined()
  await ui.unmount()
})
