import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { PromptEntry } from '../types'

// 面板 id 与插件名一致，状态契约里也用它作键。
const PANE = 'prompt-anchors'
// 每条输入在状态里最多保留的字符数，避免长文本把状态撑大。
const MAX_TEXT = 600
// 补历史时最多回读的消息条数。窗口按"消息行"计，assistant 的工具调用往返
// 也占行——长会话里真实输入只占少数行，窗口太小会把最早的输入挤出范围
// （真实复现过：500 条窗口在几百行会话里就丢了头部输入）。4096 是引擎
// 文档写明的读回上限；更长的会话头部仍可能补不全，属引擎硬界限。
const HISTORY_LIMIT = 4096

// 会话内共享的输入列表；shape 变了就会丢弃旧版本存下的值。
// entries-3：修正 seed 窗口过小导致的缺条后，丢弃旧的不完整列表重新补全。
// 注意：plugin/key 必须写字面量，校验器通过扫描源码来确认状态契约。
const entries = atom({ plugin: 'prompt-anchors', key: 'entries' } as const, [], {
  shape: 'entries-3',
})

// 是否正在补历史。做成 atom 是为了让"正在读取…"可见：
// 写入 atom 会触发面板重绘，渲染读它来区分"真的空"和"还没补完"。
const seeding = atom({ plugin: 'prompt-anchors', key: 'seeding' } as const, false, {
  shape: 'seeding-1',
})

// 最后一次跳转目标的消息 uuid（空串 = 还没跳转过）。写入触发重绘，
// 面板据此给目标条目画定位高亮——跳转后用户能看清自己停在了哪条。
const lastJumped = atom({ plugin: 'prompt-anchors', key: 'lastJumped' } as const, '', {
  shape: 'lastjumped-1',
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

/** 把文本先截断再用空格补齐到恰好 maxCells 列，用于行内对齐。 */
function padEndCells(text: string, maxCells: number): string {
  const truncated = truncateCells(text, maxCells)
  let width = 0
  for (const ch of truncated) width += cellWidth(ch.codePointAt(0) ?? 0)
  return truncated + ' '.repeat(Math.max(0, maxCells - width))
}

/** 用空格把文本左侧补齐到 maxCells 列（文本本身必须不超宽），用于右对齐。 */
export function padStartCells(text: string, maxCells: number): string {
  let width = 0
  for (const ch of text) width += cellWidth(ch.codePointAt(0) ?? 0)
  return ' '.repeat(Math.max(0, maxCells - width)) + text
}

/**
 * 行尾时间标签，三段规则：1 小时内相对时间（刚刚/Nm），同日显示时分
 * （13:44），更早显示月-日（12-10）；at 为 0（未知）或时钟偏差时不显示。
 * 标签只随下一次重绘刷新（新输入到来或面板重新打开），不做定时器。
 */
export function timeLabel(at: number, now: number): string {
  if (at <= 0) return ''
  const elapsed = now - at
  if (elapsed < 0) return ''
  if (elapsed < 60_000) return '刚刚'
  if (elapsed < 3_600_000) return `${Math.floor(elapsed / 60_000)}m`
  const then = new Date(at)
  const today = new Date(now)
  const pad = (value: number): string => String(value).padStart(2, '0')
  if (then.toDateString() === today.toDateString()) {
    return `${pad(then.getHours())}:${pad(then.getMinutes())}`
  }
  return `${pad(then.getMonth() + 1)}-${pad(then.getDate())}`
}

// 时间标签固定占的列数：最长 "13:44"/"12-10" 占 5 列，右侧对齐后左侧留出
// 的空格就是它与正文的间隔——7 列保证任何标签与正文至少隔 2 列。
const TIME_CELLS = 7

/** 序号列的宽度：按总条数自适应（9 条内 1 列，100 条内 2 列……），替代旧的固定 3 位。 */
export function indexWidthFor(total: number): number {
  return Math.max(1, String(total).length)
}

/**
 * 剥掉文本开头的系统提醒块：宿主会把 <system-reminder> 注入合并到
 * 真实输入前面（如 CLAUDE.md 上下文），不剥掉的话按"开头是注入标记
 * 就整条丢弃"的启发式过滤会连真实输入一起误杀。可以连续剥多块，
 * 返回剩余的真实输入（可能为空串）。
 */
function stripSystemReminders(text: string): string {
  let rest = text.trimStart()
  for (;;) {
    const match = rest.match(/^<system-reminder>[\s\S]*?<\/system-reminder>\s*/)
    if (!match) return rest
    rest = rest.slice(match[0].length)
  }
}

/**
 * 剥掉文本开头的中断标记块：按 ESC 中断时宿主会往会话追加合成的 user
 * 消息（transcript 里只有 interruptedMessageId、没有 origin/promptSource），
 * 文本是 "[Request interrupted by user]"，有时还和紧跟着重新输入的正文
 * 合并在同一条消息里。剥离而不是整条丢弃，真实输入才能在合并形态下存活
 * （与剥系统提醒块的思路一致）；独立的中断消息剥完为空，由空串检查过滤。
 * 可以连续剥多块，标记尾部可能有 "for tool use" 等变体和换行。
 */
function stripInterruptMarkers(text: string): string {
  let rest = text.trimStart()
  for (;;) {
    const match = rest.match(/^\[Request interrupted by user[^\]]*\]\s*/)
    if (!match) return rest
    rest = rest.slice(match[0].length)
  }
}

/** 历史消息不携带来源，剥离提醒块后按常见注入前缀做启发式过滤。 */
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

/** 单个码点上限内的 transcript 分块大小：每块 2 MiB，远离引擎 4 MiB 的单读上限。 */
const TRANSCRIPT_CHUNK = 2 * 1024 * 1024
/** transcript 读取总量上限：超过它放弃回填（保持无时间标签），防超长会话空耗。 */
const TRANSCRIPT_MAX_BYTES = 128 * 1024 * 1024

/**
 * 从磁盘 transcript 回读每条消息的时间戳（$.session.messages 的回读投影
 * 不携带时间，但 $.session.info() 给出 transcriptPath，行级 JSON 里有）。
 * 任何一步失败（无实现、被权限规则拦、文件过大）都返回空映射，条目
 * 回退到无时间标签的现状。
 */
async function seedTimestamps($: EngineInterface): Promise<Map<string, number>> {
  const stamps = new Map<string, number>()
  try {
    const { transcriptPath } = await $.session.info()
    if (!transcriptPath) return stamps
    const { size } = await $.fs.stat(transcriptPath)
    if (size > TRANSCRIPT_MAX_BYTES) return stamps

    let offset = 0
    let carry = '' // 块边界截断的残行，拼到下一块开头
    while (offset < size) {
      const length = Math.min(TRANSCRIPT_CHUNK, size - offset)
      const text = (carry + (await $.fs.read(transcriptPath, { offset, length }))) as string
      const lines = text.split('\n')
      carry = lines.pop() ?? ''
      for (const line of lines) {
        try {
          const row = JSON.parse(line) as { uuid?: unknown; timestamp?: unknown }
          if (typeof row.uuid === 'string' && typeof row.timestamp === 'string') {
            const at = Date.parse(row.timestamp)
            if (Number.isFinite(at)) stamps.set(row.uuid, at)
          }
        } catch {
          // 非 JSON 行跳过。
        }
      }
      offset += length
    }
  } catch {
    // transcript 不可读：保持空映射。
  }
  return stamps
}

/**
 * 从会话历史回读用户输入并合并进列表，返回是否补到了新条目。
 *
 * resume 的会话里历史晚于 session.start 就绪是常态：这里读到的可能是
 * 空数组（而非拒绝），所以调用方要靠延迟重试和渲染兜底补第二遍。
 */
async function seedFromHistory($: EngineInterface): Promise<boolean> {
  // 先置位再读消息：面板重绘时能看到"正在读取…"。写入 atom 会触发重绘。
  await update($, seeding, () => true)
  try {
    const history = await $.session.messages({ last: HISTORY_LIMIT })
    if (!Array.isArray(history)) return false

    // 回读接口不携带时间，从 transcript 按行补出 uuid → 时间映射。
    const stamps = await seedTimestamps($)
    const seeded: PromptEntry[] = history
      .filter(
        message =>
          message.role === 'user' &&
          !message.toolResults?.length &&
          message.uuid !== undefined,
      )
      .flatMap(message => {
        // 剥掉合并进来的提醒块和中断标记，剩下的才是用户真正敲的内容。
        const text = stripInterruptMarkers(stripSystemReminders(message.text))
        if (text.trim() === '' || looksInjected(text)) return []
        const id = message.uuid as string
        return [
          {
            id,
            text: text.slice(0, MAX_TEXT),
            // transcript 里有就回填真实时间，读不到保持 0（未知）。
            at: stamps.get(id) ?? 0,
          },
        ]
      })

    if (seeded.length === 0) return false

    let added = false
    await update($, entries, current => {
      const merged = mergeEntries(seeded, current)
      // 顺带清掉旧版本误收的中断标记条目：正常输入的 id 与它们不同，
      // 剔除不影响其他条目保留下的时间戳。
      const cleaned = merged.filter(entry => stripInterruptMarkers(entry.text).trim() !== '')
      added = cleaned.length !== current.length
      return cleaned
    })
    return added
  } finally {
    await update($, seeding, () => false)
  }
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
      const opened = await $.ui.open({ id: PANE, title: '输入历史', columns: 30 })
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
      // 剥掉合并进来的提醒块和中断标记：中断消息有时和重新输入的正文
      // 合并在同一条消息里到达，剥完剩下的才是要记录的正文。
      const text = stripInterruptMarkers(stripSystemReminders(textOf(e.message.content)))
      if (text.trim() !== '') {
        const entry: PromptEntry = {
          id: e.uuid,
          text: text.slice(0, MAX_TEXT),
          at: Date.now(),
        }
        await update($, entries, current => {
          if (current.some(one => one.id === entry.id)) return current
          // 追加时顺带剔除旧版本误收的中断标记条目。
          return [...current, entry].filter(
            one => stripInterruptMarkers(one.text).trim() !== '',
          )
        })
      }
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  // /prompt-history：主动打开面板（主动打开不受未请求 pane 的宽度限制）。
  on('command.run', { command: 'prompt-history' }, async $ => {
    const opened = await $.ui.open({ id: PANE, title: '输入历史', columns: 30 })
    if (opened.isPlaced) await $.ui.scroll({ in: PANE, to: 'end' })
    return { text: '输入历史面板已打开：点击条目跳转到对应消息。' }
  })

  // 面板内容：右侧窄栏，每条输入一行文本；超长按列宽截断并加省略号。
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const list = await read($, entries)
    const isSeeding = await read($, seeding)

    // 面板为空说明历史还没补到（启动时 transcript 未就绪、或延迟重试也没赶上）：
    // 借这次渲染兜底补一遍。首次渲染无条件补（这正是 transcript 就绪后的第一时机），
    // 之后按最小间隔节流，避免真空的会话反复回读消息。
    // 补历史会写 seeding/entries 这些渲染要读的状态，不能在渲染事务内发起：
    // microtask 可能在事务提交前抢先执行（渲染里有多个 await 让出点），
    // 所以放到时钟域，after(0) 保证跨过本帧再跑；写入后引擎会重绘本面板。
    if (list.length === 0 && (!renderSeeded || Date.now() - lastSeedAt >= SEED_RETRY_MS)) {
      renderSeeded = true
      lastSeedAt = Date.now()
      try {
        $.clock.after(0, () => {
          void seedFromHistory($).catch(() => {})
        })
      } catch {
        // 定时器起不来就退化成 microtask（有被事务吞掉的风险，靠延迟重试兜底）。
        void Promise.resolve()
          .then(() => seedFromHistory($))
          .catch(() => {})
      }
    }

    const bodyColumns = Math.max(8, e.props.bodyColumns ?? 30)
    const now = Date.now()
    const jumped = await read($, lastJumped)
    // 序号宽度按总条数自适应：之前固定 3 位，超过 999 条会错位，条数少时也白占列。
    const indexWidth = indexWidthFor(list.length)
    // 正序：1 最早，最新的在最后（最新一条的序号保持默认色作细微标记）。
    const lastIndex = list.length - 1
    const rows = list.map((entry, index) => {
      const time = timeLabel(entry.at, now)
      // 序号与正文用 ". " 分隔（头部比单空格多占 1 列，bodyWidth 同步扣掉）。
      const indexLabel = `${String(index + 1).padStart(indexWidth)}. `
      const bodyWidth = Math.max(1, bodyColumns - indexWidth - 2 - (time ? TIME_CELLS : 0))
      return { entry, index, time, indexLabel, bodyWidth, jumped: entry.id === jumped }
    })

    // 工具行只显示总数。曾有「↓ 最新」回底按钮，因引擎对 pane 的
    // ui.scroll 假成功（声称已移动、渲染不落地）移除，等引擎修复后再加回。
    const countLabel = `会话共 ${list.length} 条`

    return (
      <Box flexDirection="column" width={bodyColumns}>
        {rows.length === 0 && isSeeding && <Text dimColor>正在读取历史…</Text>}
        {rows.length === 0 && !isSeeding && (
          <Text dimColor>还没有输入。在主对话发消息后，这里会列出你的每条 prompt。</Text>
        )}
        {rows.length > 0 && (
          <Box key="toolbar" width={bodyColumns}>
            <Text dimColor>{countLabel}</Text>
          </Box>
        )}
        {rows.map(({ entry, index, time, indexLabel, bodyWidth, jumped }) => (
          <Box key={`row:${entry.id}`} width={bodyColumns}>
            <Button
              key={entry.id}
              plain
              onPress={() => {
                // 先记下跳转目标（写入触发重绘，高亮即刻可见），再滚动定位。
                // 返回 promise 让 press/点击等待整个动作完成。
                return update($, lastJumped, () => entry.id)
                  .then(() =>
                    $.ui.scroll({ to: { requestId: entry.id }, block: 'center' }),
                  )
                  .then(result => {
                    if (result.deny) {
                      void $.ui.toast(`无法跳转：${result.deny}`)
                      void $.ui.log(`prompt-anchors: 无法跳转：${result.deny}`)
                    }
                  })
                  .catch(() => {})
              }}
            >
              <Text dimColor={index !== lastIndex}>{indexLabel}</Text>
              <Text wrap="truncate-end" color={jumped ? 'green' : undefined}>
                {padEndCells(flatten(entry.text), bodyWidth)}
              </Text>
              {time !== '' && <Text dimColor>{padStartCells(time, TIME_CELLS)}</Text>}
            </Button>
          </Box>
        ))}
      </Box>
    )
  })
}
