import * as z from 'zod'
import { ORDERED_ACCOUNT_PROVIDERS } from '../agent-accounts/provider-account-order'

export const ProviderAccountOrderSchema = z.partialRecord(
  z.enum(ORDERED_ACCOUNT_PROVIDERS),
  z.array(z.string())
)
