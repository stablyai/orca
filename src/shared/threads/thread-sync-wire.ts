import type { ThreadIdentity, ThreadRecord } from './thread-record'

export type SharedSnooze =
  | { until: number; setAt: number }
  /** It ended. `returnedAt`: and was not merely replaced. `early`: before its time, by a person or a message. */
  | { endedAt: number; returnedAt?: number; early?: true; seen?: true }

/** What a computer keeps of one thread. Turns and `last` are on the clock of the host that runs it. */
type SharedThread = ThreadIdentity & Pick<ThreadRecord, 'choice' | 'reopenedAt' | 'last'>

export type SyncedThread = SharedThread & { snooze?: SharedSnooze }

/** All times are on the host's clock, `now` included, for a desktop to learn how far its own is off. */
export type ThreadsSyncResult =
  | { revision: string; now: number; unchanged: true }
  /** `floor`: this host takes no thread it does not know whose last activity is no newer. */
  | { revision: string; now: number; floor: number; threads: SyncedThread[] }
