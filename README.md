# Sent message motion

[简体中文](README.zh.md)

When you send a message, what you typed travels to its place in the chat and turns into a bubble.
On the first send, the home input box travels with your text and shrinks into the first message bubble.
The home heading, fish, and workspace row fade away as the chat input slides up and fades in from the bottom.
On phones with [Collapse composer](https://github.com/miorin-chan/dsh-mobile-utilities) enabled,
the single-line preview stays at the bottom.
Later messages lift out of the docked input box on their own, and the messages above slide up with them.

Run `pnpm install` in the checkout to build it, then choose this directory in **Plugins → Add plugin**.
There is nothing to set up. Turn the plugin off in **Plugins** to return to DSH’s own switch.

Only messages with text move. Slash commands, attachment-only messages, and queued messages appear as before,
and so does everything when the system asks for reduced motion.
The [ACP Agents](https://github.com/miorin-chan/dsh-acp-agents) home also turns its input box
into a bubble when both plugins are on.
Each plugin works independently.

[Project documentation](docs/README.md)
