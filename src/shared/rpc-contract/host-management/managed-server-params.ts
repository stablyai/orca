import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { requiredString } from '../rpc-param-primitives'

/** A managed Orca server on this host, by environment name or id. */
export const ManagedServerSelector = lazyZodSchema(() =>
  z.object({
    selector: requiredString('Missing required --environment')
  })
)

export const ManagedServerStatus = lazyZodSchema(() =>
  ManagedServerSelector.extend({
    // A phone's update row reads only versions; it skips the census, which costs the server a connection.
    skipTerminalCensus: z.boolean().optional()
  })
)

export const ManagedServerRecover = lazyZodSchema(() =>
  ManagedServerSelector.extend({
    // Restores the prelaunch snapshot over state a rejected build changed.
    acceptChangedState: z.boolean().optional()
  })
)

export const ManagedServerUpdate = lazyZodSchema(() =>
  ManagedServerSelector.extend({
    // Restarts over live terminals when the update would otherwise defer.
    force: z.boolean().optional(),
    // With force: the confirmed `--yes` that terminals orcad runs itself end when they cannot be counted.
    endInProcessTerminals: z.boolean().optional(),
    // A phone's Update anyway, as the desktop's: past the terminals the server had on this version only,
    // keeping Update's version checks (unlike force). Sent only to hosts advertising managedServer.mobile.v1.
    pastLiveTerminals: z
      .object({
        incumbentVersion: z.string().nullable(),
        uncounted: z.literal(true).optional(),
        legacyChatHandoff: z.literal(true).optional()
      })
      .optional()
  })
)
