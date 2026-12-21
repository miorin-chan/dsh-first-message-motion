# 项目文档

- [产品设计](../DESIGN.md)记录目标体验与成功标准。
- [项目约定](../AGENTS.local.md)记录开发与验证规则。

## 实现

[客户端入口](../src/client/index.tsx)注册两个 slot。
`conversation.input.overlay` 里的探针位于输入框内部。
它在开始发送时记下输入框的外观和文字，在消息被接受后启动动画。
对话中的后续消息从文字区 `data-input-scroll` 起飞，终点是最新一条消息；进入队列的消息不播放。
`shell.overlay` 里的图层承载移动的替身框，不接收指针，也不进入无障碍树。

DSH 先渲染一个临时气泡（echo），收到正式记录后用另一个元素替换它，附在气泡上的动画会随之丢失。
[飞行逻辑](../src/client/flight.ts)因此移动自己的替身框，每帧重新测量当前的气泡，替换和布局变化只会改变目标位置。
真实消息用样式规则设为透明，新换上的元素同样生效。

起飞发生在 DSH 从首页切到对话的那次提交内，所以浏览器不会先画出真实气泡。
单帧耗时过长时，动画时钟最多前进 34 毫秒，避免首次挂载对话造成跳跃。
若气泡 1.5 秒内没有出现，动画结束，页面照常显示。

曲线和插值在[几何模块](../src/lib/motion.ts)中，不依赖页面。

## 供其他首页调用

本插件启用期间提供客户端服务 [`firstMessageMotion`](../src/client/service.ts)，供自带首页的插件使用。
调用方把它当作可选服务读取，核对 `version === 1`，无需依赖本包。

```ts
ctx.inject(['firstMessageMotion'], scope => {
  const motion = scope.get('firstMessageMotion') // { version: 1, fly }
})

// 消息已被接受、输入框尚未清空时调用，然后再打开会话。
const cancel = motion.fly({ card, field, sessionId })
```

`card` 是输入框卡片，`field` 是其中的 `textarea` 或可编辑元素，`sessionId` 是即将打开的 DSH 会话。
替身框停在卡片原位，直到该会话的首条消息出现。会话不会打开时调用 `cancel()`。
减少动态效果、文字为空或卡片不可见时，`fly` 不显示任何内容。

## 升级时核对

以 DSH `0.3.0-rc.4` 为适配基线。以下 `data-*` 标记没有公开约定，改名后插件会静默停止播放。

| 标记 | 用途 |
| --- | --- |
| `data-composer-card`、`data-composer-input`、`data-input-scroll` | 动画起点和文字 |
| `data-conversation-variant`、`data-content-phase`、`data-conversation-session` | 区分主对话、首页状态和会话 |
| `data-submission-echo`、`data-chat-flow-kind` 的 `user` 与 `steering`、`data-message-bubble` | 动画终点 |
| `data-conversation-scroll`、`data-composer-seat` | 裁切范围和底部输入框 |

## 验证

运行 `npm test` 和 `npm run check`。
默认工作区中已构建 `dsh-plugin-shots` 且已安装 DSH CLI 和 Chrome 时，在本项目运行 `node scripts/verify-web.mts`。
该[实页测试](../scripts/verify-web.mts)使用临时 Web 配置和本地模拟模型，逐帧记录替身框和真实气泡，
检查每一帧恰好显示其中一个，且两者交接时的位置相差不超过 2 像素。

2026-12-21 在 DSH `0.3.0-rc.4` 的中文浅色和英文深色页面通过。
覆盖短句、换行的长文、CPU 降速 4 倍、480 像素宽、减少动态效果，以及停用后重新启用，控制台没有错误。
测试使用无头 Chrome，尚未在桌面版中观察。
发送失败、带附件的消息和途中切换会话没有在实页中触发，其中发送失败和途中切换会话由单元测试覆盖。

后续消息的转场目前只有单元测试，尚未在实页中验证。

ACP 首页的实页检查由调用方维护，见 `dsh-acp-agents` 的 `fixtures/check-message-motion.mts`。
