import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { requiredString } from '../rpc-param-primitives'
import { GIT_ACCESS_MODES } from '../../workspace-setup/environment-doctor/git-access'

/** A checkout path on the host. The RPC never re-runs setup: that executes repo code. */
export const EnvironmentDoctorParams = lazyZodSchema(() =>
  z.object({
    path: requiredString('Missing required path'),
    gitAccess: z.enum(GIT_ACCESS_MODES).optional()
  })
)
