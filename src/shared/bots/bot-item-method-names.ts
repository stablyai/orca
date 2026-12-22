// The `bots.items.*` methods whose caller the host verifies.

/** Item writes act as the calling bot chat, so the CLI sends its session and the host verifies it. */
export const BOT_ITEM_WRITE_METHOD_NAMES = [
  'bots.items.add',
  'bots.items.set',
  'bots.items.comment',
  'bots.items.done',
  'bots.items.cancel',
  'bots.items.link',
  'bots.items.reassign',
  'bots.items.snooze'
] as const

/** Item reads see only what the calling chat or worker may reach, so the CLI names its caller too. */
export const BOT_ITEM_READ_METHOD_NAMES = ['bots.items.list', 'bots.items.show'] as const
