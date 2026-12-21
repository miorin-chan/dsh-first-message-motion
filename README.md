# Sent message motion

[简体中文](README.zh.md)

When you send a message, what you typed travels to the message’s place in the chat and turns into its bubble,
instead of vanishing from one spot and appearing in another.
The first message of a new conversation takes the whole input box along; later ones lift out of the docked input box.

Requires DeepSeek Harness 0.3.0-rc.4 or a later 0.3.0 release.
Run `pnpm install` in the checkout to build it, then choose this directory in **Plugins → Add plugin**.
There is nothing to set up. Turn the plugin off in **Plugins** to return to DSH’s own switch.

Only messages with text move. Slash commands, attachment-only messages, and queued messages appear as before,
and so does everything when the system asks for reduced motion.
New conversations started from the [ACP Agents](https://github.com/miorin-chan/dsh-acp-agents) home move the same way
when both plugins are on; either one works without the other.

[Project documentation](docs/README.md)
