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
