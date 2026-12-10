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

test('长输入只占一行，且悬停不再画详情卡', async ($, on) => {
  const long = '这是一个很长的输入'.repeat(20)
  on('state.get', () => ({
    value: {
      value: { shape: 'entries-1', value: [{ id: 'm1', text: long }] },
      version: 1,
    },
  }))

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  const texts = await ui.findAll({ type: 'Text' })
  // 一条输入只画一行文本；旧版的悬停卡会多出两行。
  expect(texts).toHaveLength(1)
  const line = texts[0]!.text
  expect(line.endsWith('…')).toBe(true)
  expect(displayWidth(line)).toBeLessThanOrEqual(PANE.props.bodyColumns)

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
