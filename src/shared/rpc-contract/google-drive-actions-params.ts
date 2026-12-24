import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { GoogleCallParams as Call, GoogleRef as Ref } from './google-call-params'

const Name = lazyZodSchema(() => z.string().trim().min(1).max(1_024))

export const DriveRenameParams = lazyZodSchema(() => z.object({ ...Call, ref: Ref, name: Name }))

export const DriveCopyParams = lazyZodSchema(() =>
  z.object({ ...Call, ref: Ref, name: Name, folder: Ref.optional() })
)

export const DriveTrashParams = lazyZodSchema(() => z.object({ ...Call, ref: Ref }))

export const DriveRestoreParams = lazyZodSchema(() => z.object({ ...Call, ref: Ref }))

export const DriveShortcutParams = lazyZodSchema(() =>
  z.object({ ...Call, ref: Ref, name: Name.optional(), folder: Ref.optional() })
)
