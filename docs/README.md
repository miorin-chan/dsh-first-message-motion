# 项目文档

- [产品设计](../DESIGN.md)记录目标体验与成功标准。
- [项目约定](../AGENTS.local.md)记录开发与验证规则。

## 实现

[客户端入口](../src/client/index.tsx)注册两个 slot。
`conversation.input.overlay` 里的探针位于输入框内部。
它在开始发送时记下输入框的外观和文字，在消息被接受后启动动画。
对话中的后续消息从文字区 `data-input-scroll` 起飞，底部裁切起点停在文字区下缘，不遮挡下方工具栏；
终点是最新一条带气泡的消息，覆盖 `data-submission-echo`、`data-pending-steering` 及落盘后的 `user`/`steering` 行，
并要求行内存在 `data-message-bubble`，避免误伤排队栏里的 `data-submission-echo` 条目。
进入队列的消息不播放；处于 `next-input` 平滑滚动且新气泡起飞时仍在视口或输入区下方时，
也直接让 DSH 原生滚入，避免替身框向下掉出画面。
`shell.overlay` 里的图层承载移动的替身框，不接收指针，也不进入无障碍树。

DSH 先渲染一个临时气泡（echo），收到正式记录后用另一个元素替换它，附在气泡上的动画会随之丢失。
[飞行逻辑](../src/client/flight.ts)因此移动自己的替身框，每帧重新测量当前的气泡，替换和布局变化只会改变目标位置。
真实消息用样式规则设为透明，新换上的元素同样生效。

从 DSH 首页发送首条消息时，首页与对话在提交里复用同一张输入框卡片。
插件在发送时同时拍下卡片和输入框外的首页装饰（标题、鱼与工作区行），
并在消息被接受后先隐藏底部输入区；替身继续显示原卡片和装饰，等待消息出现。
消息出现后，插件给真实卡片设置位移和输入区高度，把框体从首页矩形滑到主输入框的最终矩形，
首页装饰的样式快照在原位淡出，替身只保留文字并在后段淡入气泡底色。
真实卡片的占位文字在下移初段隐藏，避免与还没飞走的文字叠在一起；下移期间卡片保持可操作。
其他插件的首页与对话中的后续消息沿用原来的路径：后者只飞文字区，前者仍把整张卡片带向消息。
动画结束时移除隐藏规则、样式快照和卡片上的内联样式，取消或超时也执行同样的还原。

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

以下当前 DSH 的 `data-*` 标记没有公开约定，改名后插件会静默停止播放。

| 标记 | 用途 |
| --- | --- |
| `data-composer-card`、`data-composer-input`、`data-input-scroll` | 动画起点和文字 |
| `data-composer-placeholder` | 首页下移初段隐藏的占位文字 |
| `data-conversation-variant`、`data-content-phase`、`data-conversation-session` | 区分主对话、首页状态和会话 |
| `data-submission-echo`、`data-pending-steering`、`data-chat-flow-kind` 的 `user` 与 `steering`、`data-message-bubble` | 动画终点 |
| `data-conversation-scroll`、`data-composer-seat` | 裁切范围和底部输入框 |

## 验证

运行 `npm test` 和 `npm run check`。
默认工作区中已构建 `dsh-plugin-shots` 且已安装 DSH CLI 和 Chrome 时，在本项目运行 `node scripts/verify-web.mts`。
该[实页测试](../scripts/verify-web.mts)使用临时 Web 配置和本地模拟模型，逐帧记录替身框和真实气泡，
检查每一帧恰好显示其中一个，且两者交接时的位置相差不超过 2 像素。

2026-12-23 的实页测试增加了首条消息的逐帧检查：底部输入框卡片从首页矩形出发，只向下移动并落到最终位置，
首页标题与工作区行的副本在飞行中淡出；对话中的后续消息不移动底部输入框。
在 DSH `0.3.0-rc.4` 的中文浅色、英文深色和 `collapseTiming: next-input` 三个一次性 Web 配置档上通过，
`npm run check` 全部通过。
另用逐帧录屏检查了中文浅色和英文深色下框体下移、文字上飞、装饰淡出与气泡接管的连续画面。

2026-12-21 在 DSH `0.3.0-rc.4` 的中文浅色、
英文深色及 `collapseTiming: next-input` 三个一次性 Web 配置档通过 `node scripts/verify-web.mts`，
`npm run check`（含 13 项单元测试、类型检查、产物比对与 `DSH 0.3.0-rc.4` / `cordis 4.2.1` 类型钉住）全部通过。
首页首条消息覆盖短句、换行的长文、CPU 降速 4 倍、480 像素宽、减少动态效果，
以及停用后重新启用；对话中的后续消息覆盖短句、触发内部滚动的 24 行多行草稿、480 像素宽、
运行中回车排队（不播放且队列栏不受影响）、运行中 `Cmd/Ctrl+Enter` 引导发送、底部平滑滚动落点、
滚动到顶部后的平滑滚动跳过，以及减少动态效果和停用后不播放，控制台均无错误。
另通过逐帧录屏确认起飞瞬间无闪烁、先前气泡与队列行保持可见、多行展开不覆盖底部工具栏。
测试使用无头 Chrome，尚未在桌面版中观察。
发送失败、带附件的消息和途中切换会话没有在实页中触发，其中发送失败和途中切换会话由单元测试覆盖。

ACP 首页的实页检查由调用方维护，见 `dsh-acp-agents` 的 `fixtures/check-message-motion.mts`。
