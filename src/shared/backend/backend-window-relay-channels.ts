import { OWNERSHIP_CREATED_ELSEWHERE_CHANNEL } from '../window-ownership/window-ownership-channels'
import {
  BACKEND_WINDOW_RELAY_BROADCAST_CHANNELS,
  BACKEND_WINDOW_RELAY_NOTIFY_CHANNELS,
  BACKEND_WINDOW_RELAY_WINDOW_SEND_CHANNELS
} from './backend-window-relay-channel-names'
import { CATALOG_BROADCASTS } from './backend-worktree-ipc-channels'

export {
  BACKEND_WINDOW_RELAY_BROADCAST_CHANNELS,
  BACKEND_WINDOW_RELAY_NOTIFY_CHANNELS,
  BACKEND_WINDOW_RELAY_WINDOW_SEND_CHANNELS
} from './backend-window-relay-channel-names'

const ALL_WINDOW_SENDS = [
  OWNERSHIP_CREATED_ELSEWHERE_CHANNEL,
  ...BACKEND_WINDOW_RELAY_WINDOW_SEND_CHANNELS
] as const
const EXTRA_BROADCASTS = [
  ...CATALOG_BROADCASTS,
  'agentStatus:restartOffersChanged',
  'agentStatus:legacyWorkerTerminalRecovery'
] as const
export type BackendWindowRelayBroadcastChannel =
  | (typeof BACKEND_WINDOW_RELAY_BROADCAST_CHANNELS)[number]
  | (typeof EXTRA_BROADCASTS)[number]
export type BackendWindowRelayWindowSendChannel = (typeof ALL_WINDOW_SENDS)[number]
/** Notifier channels compile only if listed; later-stage browser names compile for normal mode and are refused in backend mode. */
export type RuntimeNotifierBroadcastChannel =
  | BackendWindowRelayBroadcastChannel
  | 'browser:session:profilesChanged'
export type RuntimeNotifierWindowChannel =
  | BackendWindowRelayWindowSendChannel
  | 'runtime:clientHostedBrowserRowsChanged'
  | 'runtime:browserDriverChanged'
  | 'runtime:browserRemoteViewersChanged'

type Info =
  | {
      readonly kind: 'new-broadcast' | 'broadcast'
      readonly channel: BackendWindowRelayBroadcastChannel
    }
  | { readonly kind: 'window'; readonly channel: BackendWindowRelayWindowSendChannel }
  | {
      readonly kind: 'notify'
      readonly channel: (typeof BACKEND_WINDOW_RELAY_NOTIFY_CHANNELS)[number]
    }
const entries = <K extends Info['kind'], C extends string>(k: K, xs: readonly C[]) =>
  xs.map((channel) => [channel, { kind: k, channel }] as const)
const RELAY_CHANNELS = new Map<string, Info>([
  ...entries('new-broadcast', BACKEND_WINDOW_RELAY_BROADCAST_CHANNELS),
  ...entries('broadcast', EXTRA_BROADCASTS),
  ...entries('window', ALL_WINDOW_SENDS),
  ...entries('notify', BACKEND_WINDOW_RELAY_NOTIFY_CHANNELS)
])
export const lookupWindowRelayChannel = (ch: string): Info | null => RELAY_CHANNELS.get(ch) ?? null
