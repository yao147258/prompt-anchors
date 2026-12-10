import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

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

/** 把多行输入压成单行，并按面板宽度截断。 */
function oneLine(text: string, width: number): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  if (flat.length <= width) return flat
  return `${flat.slice(0, Math.max(1, width - 1))}…`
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

export const register: Register = on => {
  // 会话启动：注册 /inputs，补全历史，并在交互式会话里尝试打开侧栏。
  on('session.start', async ($, e, next) => {
    if (e.isInteractive) {
      await $.command.register({
        name: 'prompt-history',
        description: '显示本会话的输入历史，点击跳转到对应位置',
      })
    }

    const history = await $.session.messages({ last: HISTORY_LIMIT })
    if (Array.isArray(history)) {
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

      if (seeded.length > 0) {
        await update($, entries, current => mergeEntries(seeded, current))
      }
    }

    if (e.isInteractive) {
      // 未主动打开过的 pane 只有终端足够宽才会停靠；窄屏用 /prompt-history 打开。
      await $.ui.open({ id: PANE, title: '输入历史', columns: 24 })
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
    await $.ui.open({ id: PANE, title: '输入历史', columns: 24 })
    return { text: '输入历史面板已打开：点击横杠跳转，鼠标悬停查看内容。' }
  })

  // 面板内容：右侧窄栏，每条输入画成一条横杠；悬停时浮出完整内容。
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const list = await read($, entries)
    const bodyColumns = Math.max(8, e.props.bodyColumns ?? 24)
    // 序号占 4 格（三位数加空格），剩下的画横杠。
    const bar = '━'.repeat(Math.max(4, bodyColumns - 4))
    const offset = e.props.scroll?.offset ?? 0
    const bodyRows = e.props.scroll?.bodyRows ?? 24
    const rows = list.map((entry, index) => ({ entry, index })).reverse()

    return (
      <Box flexDirection="column">
        {rows.length === 0 && <Text dimColor>还没有输入。</Text>}
        {rows.map(({ entry, index }, rowIndex) => {
          // 屏幕下半部分的条目，预览卡向上展开，避免被面板底部裁掉。
          const above = rowIndex - offset > bodyRows / 2
          return (
            <Box key={`row:${entry.id}`} flexDirection="column">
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
                <Text dimColor>{`${String(index + 1).padStart(3, ' ')} `}</Text>
                <Text dimColor>{bar}</Text>
              </Button>
              <Box
                position="absolute"
                left={0}
                {...(above ? { bottom: 1 } : { top: 1 })}
                display="none"
                hover={{ display: 'flex' }}
              >
                <Box
                  borderStyle="round"
                  paddingX={1}
                  flexDirection="column"
                  width={bodyColumns}
                >
                  <Text dimColor>{`#${index + 1}`}</Text>
                  <Text maxLines={6}>{oneLine(entry.text, 400)}</Text>
                </Box>
              </Box>
            </Box>
          )
        })}
      </Box>
    )
  })
}
