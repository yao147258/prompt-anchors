import { expect, test } from 'claude-code/testing'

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

test('空列表在每种 surface 上都显示提示', async ($, on) => {
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })

    expect((await ui.find({ type: 'Text', text: /还没有输入/ }))?.text).toBe('还没有输入。')
    await ui.unmount()
  }
})

test('旧版本存下的值会被 shape 丢弃', async ($, on) => {
  // 没有 entries-1 这个 shape 标签的值，按初始值处理。
  on('state.get', () => ({
    value: { value: [{ id: 'old', text: '旧数据' }], version: 1 },
  }))

  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })

  expect((await ui.find({ type: 'Text', text: /还没有输入/ }))?.text).toBe('还没有输入。')
  await ui.unmount()
})

test('会话启动时注册命令并尝试打开面板', async ($, on) => {
  let registered = ''
  let opened = false

  on('command.register', (_, e) => {
    registered = e.name
    return { value: { command: e.name } }
  })
  on('ui.open', () => {
    opened = true
    return { value: { isPlaced: false, reason: 'test' } }
  })
  on('session.messages', () => ({ value: [] }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  expect(registered).toBe('prompt-history')
  expect(opened).toBe(true)
})
