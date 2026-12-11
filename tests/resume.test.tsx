import { expect, mock, test } from 'claude-code/testing'
import type { On, SessionMessage } from 'claude-code'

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

// ranged read 返回的历史行形状：{ role, text, uuid, toolUses }。
const HISTORY: SessionMessage[] = [
  { role: 'user', uuid: 'h1', text: '第一条历史输入', toolUses: [] },
  {
    role: 'user',
    uuid: 'h2',
    text: '<task-notification>\n<task-id>x</task-id>\n内容',
    toolUses: [],
  },
  { role: 'user', uuid: 'h3', text: '第二条历史输入', toolUses: [] },
]

/** 常规 mock：命令注册、打开面板都放行但不产生副作用；时钟由 mock.clock 提供。 */
function mockSessionShell(on: On): void {
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('ui.open', () => ({ value: { isPlaced: false, reason: 'test' } }))
  on('ui.scroll', () => ({}))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
}

test('resume 时启动补不到历史，面板渲染时补上', async ($, on) => {
  const clock = mock.clock(on)
  let calls = 0
  on('session.messages', () => {
    calls += 1
    // 第一次（session.start 里）transcript 尚未就绪：返回空。
    return { value: calls === 1 ? [] : HISTORY }
  })
  mockSessionShell(on)

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  // 渲染兜底异步补历史：写入 entries 后引擎重绘，等几拍让它收敛。
  let found = false
  for (let i = 0; i < 20 && !found; i += 1) {
    found = (await ui.find({ type: 'Text', text: /第一条历史输入/ })) !== undefined
    if (!found) await clock.settle()
  }
  expect(found).toBe(true)
  expect((await ui.find({ type: 'Text', text: /第二条历史输入/ }))).toBeDefined()
  expect((await ui.find({ type: 'Text', text: /task-notification/ }))).toBeUndefined()
  await ui.unmount()
})

test('session.start 补空后，延迟重试也能补上', async ($, on) => {
  const clock = mock.clock(on)
  let calls = 0
  on('session.messages', () => {
    calls += 1
    // 前两次（session.start 与首次延迟重试）都空，transcript 很晚才就绪。
    return { value: calls <= 2 ? [] : HISTORY }
  })
  mockSessionShell(on)

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  // 面板未打开（isPlaced: false），只有延迟重试这条路：推到 6 秒的重试点之后。
  await clock.advance(7_000)

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /第一条历史输入/ }))).toBeDefined()
  await ui.unmount()
})

test('启动时就能读到历史，直接补上', async ($, on) => {
  mock.clock(on)
  on('session.messages', () => ({ value: HISTORY }))
  mockSessionShell(on)

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /第一条历史输入/ }))).toBeDefined()
  await ui.unmount()
})

test('真正的新会话没有历史，面板保持空态提示', async ($, on) => {
  mock.clock(on)
  on('session.messages', () => ({ value: [] }))
  mockSessionShell(on)

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /还没有输入/ }))).toBeDefined()
  await ui.unmount()
})

test('剥掉合并进真实输入开头的系统提醒块', async ($, on) => {
  mock.clock(on)
  // 宿主会把 <system-reminder> 注入合并到真实输入前面（如 CLAUDE.md 上下文），
  // 不能因为整条 text 以注入标记开头就连真实输入一起丢弃。
  on('session.messages', () => ({
    value: [
      {
        role: 'user',
        uuid: 'h1',
        text: '<system-reminder>\nCLAUDE.md 的内容\n</system-reminder>\n给我提出一些本插件的UI优化',
        toolUses: [],
      },
      {
        role: 'user',
        uuid: 'h2',
        text: '<task-notification>\n<task-id>x</task-id>\n内容',
        toolUses: [],
      },
    ],
  }))
  mockSessionShell(on)

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  // 真实输入保留，且剥离后的文本不带提醒块内容。
  const body = await ui.find({ type: 'Text', text: /给我提出一些本插件的UI优化/ })
  expect(body).toBeDefined()
  expect(body!.text).not.toContain('CLAUDE.md')
  // 纯注入（task-notification）仍然整条过滤。
  expect(await ui.find({ type: 'Text', text: /task-notification/ })).toBeUndefined()
  await ui.unmount()
})

test('seed 请求足够大的历史窗口，最早输入不被工具往返挤出', async ($, on) => {
  mock.clock(on)
  let requestedLast = 0
  // 模拟长会话：前面是大段工具往返，真实输入夹在中间和末尾。
  const filler: SessionMessage[] = Array.from({ length: 600 }, (_, i) =>
    i % 2 === 0
      ? { role: 'user' as const, uuid: `tool-${i}`, text: '', toolUses: [] }
      : { role: 'assistant' as const, uuid: `asst-${i}`, text: '好的。', toolUses: [] },
  )
  on('session.messages', (_, e) => {
    requestedLast = e.last as number
    return {
      value: [
        { role: 'user', uuid: 'h-early', text: '最早的输入', toolUses: [] },
        ...filler,
        { role: 'user', uuid: 'h-late', text: '最新的输入', toolUses: [] },
      ],
    }
  })
  mockSessionShell(on)

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  // 窗口必须远超旧值 500：长会话里每轮对话都带大量工具往返，
  // 500 条窗口会把最早的用户输入挤出范围（真实场景复现过）。
  // 4096 是引擎文档写明的读回上限。
  expect(requestedLast).toBe(4096)

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /最早的输入/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /最新的输入/ })).toBeDefined()
  await ui.unmount()
})

test('entries-2 的旧值在 entries-3 下也会被丢弃', async ($, on) => {
  // 注意：直接 mock state.get 注入的值本来就过不了引擎的 shape 校验（标签由引擎打），
  // 这里断言的是“注入值渲染不出来”这一外部可见行为，作为契约变更的回归锚点。
  on('state.get', () => ({
    value: {
      shape: 'entries-2',
      value: [{ id: 'old', text: '旧契约数据', at: 0 }],
      version: 1,
    },
  }))

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })

  expect((await ui.find({ type: 'Text', text: /旧契约数据/ }))).toBeUndefined()
  await ui.unmount()
})

test('整条都是系统提醒块的历史不记录', async ($, on) => {
  mock.clock(on)
  on('session.messages', () => ({
    value: [
      {
        role: 'user',
        uuid: 'h1',
        text: '<system-reminder>\n背景信息\n</system-reminder>',
        toolUses: [],
      },
    ],
  }))
  mockSessionShell(on)

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.findAll({ type: 'Text', text: /背景信息/ })).toHaveLength(0)
  await ui.unmount()
})

test('补历史从 transcript 回填时间戳，条目显示时间标签', async ($, on) => {
  const clock = mock.clock(on)
  // transcript JSONL 每行带 uuid 和 timestamp（$.session.messages 不给时间，
  // 从 $.session.info() 的 transcriptPath 分页读回来按 uuid 匹配）。
  const stamp = new Date(Date.now() - 3 * 60_000).toISOString()
  const jsonl = [
    JSON.stringify({ uuid: 'h1', timestamp: stamp, type: 'user' }),
    JSON.stringify({ uuid: 'h2', timestamp: new Date().toISOString(), type: 'user' }),
    'not-json-line',
  ].join('\n')
  on('session.messages', () => ({
    value: [
      { role: 'user', uuid: 'h1', text: '三分钟前的输入', toolUses: [] },
      { role: 'user', uuid: 'h2', text: '刚刚的输入', toolUses: [] },
    ],
  }))
  on('session.info', () => ({ value: { transcriptPath: 'C:/t/session.jsonl' } }))
  on('fs.stat', () => ({ value: { size: jsonl.length } }))
  on('fs.read', (_, e) => {
    const { offset = 0, length = jsonl.length } = (e ?? {}) as {
      offset?: number
      length?: number
    }
    return { value: jsonl.slice(offset, offset + length) }
  })
  mockSessionShell(on)

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  // 回填生效：3 分钟前的历史条目带 "3m" 标签（回填失败时 at=0 不会有标签）。
  let found = false
  for (let i = 0; i < 20 && !found; i += 1) {
    found = (await ui.find({ type: 'Text', text: /^ +3m$/ })) !== undefined
    if (!found) await clock.settle()
  }
  expect(found).toBe(true)
  expect(await ui.find({ type: 'Text', text: /刚刚/ })).toBeDefined()
  await ui.unmount()
})
