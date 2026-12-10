/**
 * 输入历史里的一条记录。
 *
 * id 是消息在 transcript 中的 uuid，也是 ui.render 读取到的消息 id，
 * 因此可以直接作为 $.ui.scroll 的 requestId 用来定位。
 *
 * at 是这条输入的记录时刻（Date.now() 毫秒）；0 表示时间未知
 * （resume 补历史时消息不携带时间），面板不会为它显示时间标签。
 */
export type PromptEntry = { id: string; text: string; at: number }

declare module 'claude-code' {
  interface PluginState {
    'prompt-anchors': {
      entries: Shaped<PromptEntry[]>
      seeding: Shaped<boolean>
      /** 最后一次跳转目标的消息 uuid；空串表示还没跳转过。 */
      lastJumped: Shaped<string>
    }
  }
}
