# prompt-anchors（输入历史）

一个 Claude Code 侧栏插件：列出当前会话里你亲手输入的每条 prompt，点击任意一条，主对话会滚动并居中到对应的那条消息，不用再手动翻找。

## 安装

在 Claude Code 终端里运行：

```
/plugin install prompt-anchors --marketplace yao147258/prompt-anchors
```

按提示添加 marketplace（输入 `y`），再选择安装范围。也可以在 shell 里执行：

```
claude plugin install prompt-anchors --marketplace yao147258/prompt-anchors
```

桌面应用：点击输入框旁的 `+` → Plugins → Add marketplace，填入 `yao147258/prompt-anchors`，然后 Add plugin。

## 使用

- 在会话里运行 `/prompt-history` 打开面板；在足够宽的 fullscreen 终端里，插件也会随会话自动尝试打开侧栏。
- 面板按时间倒序显示：最新的输入在最上面，序号仍按时间从 1 开始。
- 点击条目即可跳转到对应的用户消息。
- 只记录你自己敲入的内容（本机键盘或手机端），不收录后台任务通知、其他 agent/队友消息和插件注入。

## 说明与边界

- 跳转依赖 surface 支持 transcript 滚动：终端 fullscreen 布局、桌面 app、VS Code 支持；终端主屏（tmux 默认、或 `CLAUDE_CODE_NO_FLICKER=0`）不支持程序化滚动，此时会给出提示。
- resume 的历史补全基于 `$.session.messages`，该接口不携带来源信息，旧会话可能混入极少量系统注入行。
- 列表保存在会话内的 `$.state` 中，不跨会话持久化。
