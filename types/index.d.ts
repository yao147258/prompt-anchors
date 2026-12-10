/**
 * 输入历史里的一条记录。
 *
 * id 是消息在 transcript 中的 uuid，也是 ui.render 读取到的消息 id，
 * 因此可以直接作为 $.ui.scroll 的 requestId 用来定位。
 */
export type PromptEntry = { id: string; text: string }

declare module 'claude-code' {
  interface PluginState {
    'prompt-anchors': { entries: Shaped<PromptEntry[]> }
  }
}
