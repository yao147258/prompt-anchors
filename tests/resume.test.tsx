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
