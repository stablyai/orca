import * as z from 'zod'
import { lazyZodSchema } from '../../../schema/lazy-zod-schema'

export const MOBILE_BROWSER_TUNNEL_METHOD = 'network.mobileBrowserTunnel' as const
export const MOBILE_BROWSER_TUNNEL_UNSUBSCRIBE_METHOD =
  'network.mobileBrowserTunnel.unsubscribe' as const

// The workspace picks the network the page sees: this host, its WSL distro or its SSH target.
export const MobileBrowserTunnelParams = lazyZodSchema(() =>
  z.object({ workspaceId: z.string().min(1).max(1024) })
)

export const MobileBrowserTunnelUnsubscribeParams = lazyZodSchema(() =>
  z.object({ subscriptionId: z.string().min(1).max(256) })
)

export type MobileBrowserTunnelEvent =
  // subscriptionId names this tunnel for the unsubscribe method. networkKey names an SSH or WSL network, stable across
  // reconnects, so the phone keeps its sign-ins apart; absent on the host's own network.
  | { type: 'ready'; tunnelGeneration: number; subscriptionId: string; networkKey?: string }
  | { type: 'closed'; tunnelGeneration: number }
