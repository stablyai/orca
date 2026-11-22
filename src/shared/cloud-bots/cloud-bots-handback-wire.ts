// C1: a takeover's saved work (DESIGN 13.19, WS-14). Opening it is the workspace access route
// (WS-5), read-only on the retained allocation. Rules: see cloud-bots-wire.ts.
import * as z from 'zod'
import { RequestId, WireVersion } from './cloud-bots-wire-primitives'

// POST /v1/cloud-bots/workspaces/:workspaceId/handback-saved/dismiss: idempotent, and 404 for
// anyone but the person whose takeover it was.
export const DismissHandbackSavedRequest = z.strictObject({ v: WireVersion, requestId: RequestId })
export const DismissHandbackSavedResponse = z.looseObject({ dismissed: z.literal(true) })
