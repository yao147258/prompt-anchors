# prompt-anchors（输入历史 / Prompt History）

[中文](#中文) | [English](#english)

## 中文

一个 Claude Code 侧栏插件：列出当前会话里你亲手输入的每条 prompt，点击任意一条，主对话会滚动并居中到对应的那条消息，不用再手动翻找。

### 安装

在 Claude Code 终端里运行：

```
/plugin install prompt-anchors --marketplace yao147258/prompt-anchors
```

按提示添加 marketplace（输入 `y`），再选择安装范围。也可以在 shell 里执行：

```
claude plugin install prompt-anchors --marketplace yao147258/prompt-anchors
```

桌面应用：点击输入框旁的 `+` → Plugins → Add marketplace，填入 `yao147258/prompt-anchors`，然后 Add plugin。

### 使用

![输入历史侧栏面板：右侧窄栏列出本会话的输入，点击任意条目跳转到对应消息](docs/screenshots/prompt-history-pane.png)

- 在会话里运行 `/prompt-history` 打开面板；在足够宽的 fullscreen 终端里，插件也会随会话自动尝试打开侧栏。
- 面板是右侧 30 列窄栏：顶部一行显示总条数；每条输入一行，序号弱化显示（最新一条的序号保持高亮），正文超长自动省略；顺序为正序（1 最早，最新的在最后），打开时自动滚到最新一条。
- 每条输入在行尾显示时间：一小时内的显示相对时间（`刚刚`、`5m`），同日更早的显示时分（`08:05`），再早的显示月-日（`12-10`）。时间未知（如 transcript 读不到）的条目不显示。
- 点击条目跳转到对应的用户消息；跳转后目标条目以绿色高亮标记，一眼能看到自己停在了哪条。
- resume 后正在回读历史时，面板会先显示「正在读取历史…」，补完自动替换为列表。
- 只记录你自己敲入的内容（本机键盘或手机端），不收录后台任务通知、其他 agent/队友消息、插件注入和按 ESC 中断产生的「[Request interrupted by user]」标记（旧版本误收的这类条目会在下次补历史时自动清除）。

### 先启用 fullscreen

右侧停靠和点击跳转都依赖 Claude Code 的 fullscreen（alt-screen）渲染器。先运行一次：

```
/tui fullscreen
```

它会自动重启并恢复当前会话；也可以设置 `"tui": "fullscreen"` 或 `CLAUDE_CODE_NO_FLICKER=1` 后重启。主屏模式下 pane 只能内联在输入框上方，且 transcript 无法程序化滚动。

### 说明与边界

- 跳转依赖 surface 支持 transcript 滚动：终端 fullscreen 布局、桌面 app、VS Code 支持；终端主屏（`tui: "default"`、tmux 默认、或 `CLAUDE_CODE_NO_FLICKER=0`）不支持程序化滚动，此时会在会话里提示失败原因。
- resume 的历史补全基于 `$.session.messages`，该接口不携带来源信息和时间；补读按消息行计、上限 4096 行（引擎硬界限），超过 4096 行的超长会话最早输入可能补不全。合并进用户输入的系统提醒块和中断标记会被剥掉后再收录。历史条目的时间从 transcript 文件（`$.session.info()` 的 `transcriptPath`）按消息 id 回读补齐，读不到时不显示时间标签。
- 列表保存在会话内的 `$.state` 中，不跨会话持久化。

### 许可证

本项目基于 [MIT License](LICENSE) 开源。

## English

A Claude Code sidebar plugin that lists every prompt you typed in the current session. Click any entry and the main conversation scrolls to that message, centered — no more manual searching.

### Install

In the Claude Code terminal:

```
/plugin install prompt-anchors --marketplace yao147258/prompt-anchors
```

Confirm adding the marketplace (`y`), then choose an installation scope. From a shell:

```
claude plugin install prompt-anchors --marketplace yao147258/prompt-anchors
```

Desktop app: click `+` next to the input box → Plugins → Add marketplace, enter `yao147258/prompt-anchors`, then Add plugin.

### Usage

![The prompt history pane: a narrow sidebar on the right listing the prompts you typed this session; click any entry to jump to it](docs/screenshots/prompt-history-pane.png)

- Run `/prompt-history` to open the pane. In a wide enough fullscreen terminal, the plugin also tries to open the sidebar automatically when the session starts.
- The pane is a 30-column column on the right: a header row shows the entry count; each prompt is shown on one line with a dimmed index (the newest entry's index stays bright), truncated with an ellipsis when too long. Entries are in chronological order (1 is the earliest, the newest is last), and the pane scrolls to the newest entry when opened.
- Each entry shows a time at the end of the line: within the last hour a relative time (`刚刚`, `5m`), earlier today a clock time (`08:05`), older entries a date (`12-10`). Entries with an unknown time (e.g. transcript unreadable) show nothing.
- Click an entry to jump to the corresponding user message. The entry you jumped to is highlighted in green, so you can always see where you landed.
- While resume-time history is being read, the pane shows "正在读取历史…" until the list arrives.
- Only prompts you type yourself (local keyboard or mobile) are recorded. Background task notifications, messages from other agents/teammates, and plugin injections are excluded.

### Enable fullscreen first

Docking on the right and click-to-jump both depend on Claude Code's fullscreen (alt-screen) renderer. Run once:

```
/tui fullscreen
```

It restarts and restores the current session automatically. Alternatively, set `"tui": "fullscreen"` or `CLAUDE_CODE_NO_FLICKER=1` and restart. In main-screen mode the pane can only be drawn inline above the input box, and the transcript cannot be scrolled programmatically.

### Notes and limitations

- Jumping requires a surface that supports transcript scrolling: the fullscreen terminal layout, the desktop app, and VS Code do. The terminal's main screen (`tui: "default"`, the default under tmux, or `CLAUDE_CODE_NO_FLICKER=0`) does not support programmatic scrolling; when that happens the reason is reported in the conversation.
- Resume-time history seeding uses `$.session.messages`, which does not carry origin information or time. Seeding reads by message rows with a hard engine limit of 4,096 rows, so in extremely long sessions the earliest prompts may fall outside the window. System-reminder blocks and interrupt markers merged into a user prompt are stripped before recording. Historical entry times are back-filled from the transcript file (the `transcriptPath` from `$.session.info()`) by message id; when unreadable, no time label is shown.
- The list lives in the session's `$.state` and is not persisted across sessions.

### License

Released under the [MIT License](LICENSE).
