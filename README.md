# Sent message motion

[简体中文](README.zh.md)

When you send a message, what you typed travels to its place in the chat and turns into a bubble.
On the first send, the text rises from where you typed it as the home heading, fish, and workspace row fade out.
The input box appears directly at the bottom of the chat.
On phones with [Collapse composer](https://github.com/miorin-chan/dsh-mobile-utilities) enabled,
the single-line preview appears at the bottom immediately while the text travels to its bubble.
Later messages lift out of the docked input box on their own, and the messages above slide up with them.

Run `pnpm install` in the checkout to build it, then choose this directory in **Plugins → Add plugin**.
There is nothing to set up. Turn the plugin off in **Plugins** to return to DSH’s own switch.

Only messages with text move. Slash commands, attachment-only messages, and queued messages appear as before,
and so does everything when the system asks for reduced motion.
New conversations started from the [ACP Agents](https://github.com/miorin-chan/dsh-acp-agents) home move the same way
when both plugins are on; either one works without the other.

[Project documentation](docs/README.md)
