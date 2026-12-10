import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { PromptEntry } from '../types'

// 面板 id 与插件名一致，状态契约里也用它作键。
const PANE = 'prompt-anchors'
// 每条输入在状态里最多保留的字符数，避免长文本把状态撑大。
const MAX_TEXT = 600
// 补历史时最多回读的消息条数。
const HISTORY_LIMIT = 500

// 会话内共享的输入列表；shape 变了就会丢弃旧版本存下的值。
// 注意：plugin/key 必须写字面量，校验器通过扫描源码来确认状态契约。
const entries = atom({ plugin: 'prompt-anchors', key: 'entries' } as const, [], {
  shape: 'entries-1',
})

// 上次尝试补历史的时刻（Date.now() 的毫秒），0 表示从未试过。
let lastSeedAt = 0
// 渲染兜底是否已经补过第一遍：首次渲染无条件补，之后按最小间隔节流。
let renderSeeded = false
// 补历史重试的最小间隔：真正的空会话不必每次渲染都回读一遍消息。
const SEED_RETRY_MS = 5000
// transcript 异步载入时的延迟补历史时点（resume 后历史经常晚于 session.start 就绪）。
const SEED_DELAYS_MS = [2_000, 6_000]

/** 把多行输入压成单行。 */
function flatten(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/** 单个码点在终端里占的列数：东亚宽字符和表情占 2 列，组合符号不占宽。 */
function cellWidth(code: number): number {
  if (code === 0) return 0
  // 组合附加符号，附着在前一个字符上。
  if (
    (code >= 0x0300 && code <= 0x036f) ||
    (code >= 0x1ab0 && code <= 0x1aff) ||
    (code >= 0x1dc0 && code <= 0x1dff) ||
    (code >= 0x20d0 && code <= 0x20ff) ||
    (code >= 0xfe20 && code <= 0xfe2f)
  ) {
    return 0
  }
  // 东亚宽字符、全角字符和表情。
  if (
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe10 && code <= 0xfe19) ||
    (code >= 0xfe30 && code <= 0xfe6f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    (code >= 0x1f000 && code <= 0x1faff) ||
    (code >= 0x20000 && code <= 0x3fffd)
  ) {
    return 2
  }
  return 1
}

/**
 * 把文本裁到最多 maxCells 列，超出时以省略号收尾。
 *
 * 面板靠这个保证每条只占一行：即使渲染器没有按 wrap 截断，
 * 内容本身也已经放得下。
 */
function truncateCells(text: string, maxCells: number): string {
  let total = 0
  for (const ch of text) total += cellWidth(ch.codePointAt(0) ?? 0)
  if (total <= maxCells) return text

  const budget = Math.max(0, maxCells - 1) // 省略号占 1 列
  let used = 0
  let out = ''
  for (const ch of text) {
    const width = cellWidth(ch.codePointAt(0) ?? 0)
    if (used + width > budget) break
    used += width
    out += ch
  }
  return `${out}…`
}

/** 历史消息不携带来源，只能按常见注入前缀做启发式过滤。 */
function looksInjected(text: string): boolean {
  const head = text.trimStart()
  return [
    '<system-reminder>',
    '<local-command',
    '<command-name>',
    '<command-message>',
    '<command-args>',
    '<task-notification>',
    'Caveat: The messages below were generated',
    'This session is being continued from a previous conversation',
  ].some(marker => head.startsWith(marker))
}

/** 取出消息所有文本块拼成的正文。 */
function textOf(content: readonly { type: string; text?: string }[]): string {
  const parts: string[] = []
  for (const block of content) {
    if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join('\n').trim()
}

/** 合并两份列表，按 id 去重；seeded 在前，保持时间顺序。 */
function mergeEntries(seeded: PromptEntry[], current: PromptEntry[]): PromptEntry[] {
  const byId = new Map<string, PromptEntry>()
  for (const entry of seeded) byId.set(entry.id, entry)
  for (const entry of current) if (!byId.has(entry.id)) byId.set(entry.id, entry)
  return [...byId.values()]
}

/**
 * 从会话历史回读用户输入并合并进列表，返回是否补到了新条目。
 *
 * resume 的会话里历史晚于 session.start 就绪是常态：这里读到的可能是
 * 空数组（而非拒绝），所以调用方要靠延迟重试和渲染兜底补第二遍。
 */
async function seedFromHistory($: EngineInterface): Promise<boolean> {
  const history = await $.session.messages({ last: HISTORY_LIMIT })
  if (!Array.isArray(history)) return false

  const seeded: PromptEntry[] = history
    .filter(
      message =>
        message.role === 'user' &&
        !message.toolResults?.length &&
        message.uuid !== undefined &&
        message.text.trim() !== '' &&
        !looksInjected(message.text),
    )
    .map(message => ({
      id: message.uuid as string,
      text: message.text.slice(0, MAX_TEXT),
    }))

  if (seeded.length === 0) return false

  let added = false
  await update($, entries, current => {
    const merged = mergeEntries(seeded, current)
    added = merged.length !== current.length
    return merged
  })
  return added
}

export const register: Register = on => {
  // 会话启动：注册 /inputs，补全历史，并在交互式会话里尝试打开侧栏。
  on('session.start', async ($, e, next) => {
    if (e.isInteractive) {
      await $.command.register({
        name: 'prompt-history',
        description: '显示本会话的输入历史，点击跳转到对应位置',
      })
    }

    // 启动即补一次历史。resume 的会话里 transcript 常常晚于本事件就绪，
    // 此时读到的是空列表；下面用延迟重试和渲染兜底补第二遍。
    lastSeedAt = Date.now()
    await seedFromHistory($).catch(() => {})

    if (e.isInteractive) {
      // 未主动打开过的 pane 只有终端足够宽才会停靠；窄屏用 /prompt-history 打开。
      const opened = await $.ui.open({ id: PANE, title: '输入历史', columns: 24 })
      // 正序排列时最新的输入在最下面，打开后滚到尾部。
      if (opened.isPlaced) await $.ui.scroll({ in: PANE, to: 'end' })

      // transcript 稍后才就绪的情况：列表还是空就再试几次。
      // 面板没停靠时没有渲染兜底，这里的延迟重试就是唯一补救。
      for (const delay of SEED_DELAYS_MS) {
        try {
          $.clock.after(delay, async () => {
            const list = await read($, entries)
            if (list.length === 0) await seedFromHistory($).catch(() => {})
          })
        } catch {
          // 定时器起不来就只靠渲染兜底。
        }
      }
    }

    return next(e)
  })

  // 记录你自己敲入的每条 prompt（过滤任务通知、其他 agent、插件消息等）。
  on('session.append', async ($, e, next) => {
    const fromPerson = e.origin.kind === 'composer' || e.origin.kind === 'bridge'
    if (
      e.door === 'prompt' &&
      e.agentId === undefined &&
      e.message.type === 'user' &&
      !e.message.isMeta &&
      fromPerson
    ) {
      const text = textOf(e.message.content)
      if (text !== '') {
        const entry: PromptEntry = { id: e.uuid, text: text.slice(0, MAX_TEXT) }
        await update($, entries, current =>
          current.some(one => one.id === entry.id) ? current : [...current, entry],
        )
      }
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  // /prompt-history：主动打开面板（主动打开不受未请求 pane 的宽度限制）。
  on('command.run', { command: 'prompt-history' }, async $ => {
    const opened = await $.ui.open({ id: PANE, title: '输入历史', columns: 24 })
    if (opened.isPlaced) await $.ui.scroll({ in: PANE, to: 'end' })
    return { text: '输入历史面板已打开：点击条目跳转到对应消息。' }
  })

  // 面板内容：右侧窄栏，每条输入一行文本；超长按列宽截断并加省略号。
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const list = await read($, entries)

    // 面板为空说明历史还没补到（启动时 transcript 未就绪、或延迟重试也没赶上）：
    // 借这次渲染兜底补一遍。首次渲染无条件补（这正是 transcript 就绪后的第一时机），
    // 之后按最小间隔节流，避免真空的会话反复回读消息。
    // 补历史会写 entries，不能在渲染中同步改它读的值，放到本帧之外，
    // 写入后引擎会重绘本面板。
    if (list.length === 0 && (!renderSeeded || Date.now() - lastSeedAt >= SEED_RETRY_MS)) {
      renderSeeded = true
      lastSeedAt = Date.now()
      void seedFromHistory($).catch(() => {})
    }

    const bodyColumns = Math.max(8, e.props.bodyColumns ?? 24)
    // 行首是 3 位序号加一个空格，正文只剩这些列。
    const textColumns = Math.max(1, bodyColumns - 4)
    // 正序：1 最早，最新的在最后。
    const rows = list.map((entry, index) => ({ entry, index }))

    return (
      <Box flexDirection="column" width={bodyColumns}>
        {rows.length === 0 && <Text dimColor>还没有输入。</Text>}
        {rows.map(({ entry, index }) => (
          <Box key={`row:${entry.id}`} width={bodyColumns}>
            <Button
              key={entry.id}
              plain
              onPress={() => {
                void $.ui
                  .scroll({ to: { requestId: entry.id }, block: 'center' })
                  .then(result => {
                    if (result.deny) {
                      void $.ui.toast(`无法跳转：${result.deny}`)
                      void $.ui.log(`prompt-anchors: 无法跳转：${result.deny}`)
                    }
                  })
                  .catch(() => {})
              }}
            >
              <Text wrap="truncate-end" maxLines={1}>
                {`${String(index + 1).padStart(3, ' ')} ${truncateCells(
                  flatten(entry.text),
                  textColumns,
                )}`}
              </Text>
            </Button>
          </Box>
        ))}
      </Box>
    )
  })
}
