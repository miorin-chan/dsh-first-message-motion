# Changelog

## Unreleased

- Keep the first message at its starting point until the chat is ready, even when the home closes early.
- Turn the home input box into the first message bubble and bring the chat input up from the bottom.
- Ease the chat input into place and keep its top edge and shadow visible as the animation ends.

## 0.1.4 — 2026-12-30

- Animate only newly submitted local messages, even when an older inbox item becomes visible again.

## 0.1.3 — 2026-12-29

- Keep the phone composer preview in place during the first send.
- Adopt shared web-drive profile harness in verify-web.
- Reuse prefersReducedMotion from dsh-client-micro-ui.

## 0.1.2 — 2026-12-28

- Slide the earlier messages up together with a new one instead of letting them jump ahead of it.
- Keep the move smooth when a reply arrives while the message is still on its way.
- Start and stop gently, with the text exactly in place at both ends.
- Fade the chat in only after the home heading and workspace row are gone.

## 0.1.1 — 2026-12-26

- Support the DSH 0.4.0 release line.
- Slide the home composer into the docked composer on send and copy only needed styles
  so transitions start without a stall.

## 0.1.0

- Initial public release.
