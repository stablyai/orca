import * as z from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

const DISALLOWED_CHARS = /[\p{Cc}\p{Cf}]/u
const DISALLOWED_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype'])

const FolderId = lazyZodSchema(() =>
  z
    .string()
    .trim()
    .min(1)
    .max(200)
    .refine(
      (value) => !DISALLOWED_KEYS.has(value) && !DISALLOWED_CHARS.test(value),
      'Invalid folder'
    )
)

const FolderName = lazyZodSchema(() =>
  z
    .string()
    .trim()
    .min(1)
    .max(80)
    .refine((value) => !DISALLOWED_CHARS.test(value), 'Invalid folder name')
)

const EntryKey = lazyZodSchema(() =>
  z
    .string()
    .trim()
    .min(1)
    .max(500)
    .refine(
      (value) => !DISALLOWED_KEYS.has(value) && !DISALLOWED_CHARS.test(value),
      'Invalid entry'
    )
)

export const BotSidebarFolderSchema = lazyZodSchema(() =>
  z.object({
    id: FolderId,
    name: FolderName,
    parentId: FolderId.nullable()
  })
)

export const BotSidebarFoldersListParams = null

export const BotSidebarFolderCreateParams = lazyZodSchema(() =>
  z.object({
    name: FolderName,
    parentId: FolderId.nullable().optional()
  })
)

export const BotSidebarFolderRenameParams = lazyZodSchema(() =>
  z.object({
    folderId: FolderId,
    name: FolderName
  })
)

export const BotSidebarFolderMoveParams = lazyZodSchema(() =>
  z.object({
    folderId: FolderId,
    parentId: FolderId.nullable()
  })
)

export const BotSidebarFolderDeleteParams = lazyZodSchema(() =>
  z.object({
    folderId: FolderId
  })
)

/** Omitted `folderId` restores automatic group membership; null is an explicit root placement. */
export const BotSidebarFolderPlaceParams = lazyZodSchema(() =>
  z.object({
    entryKey: EntryKey,
    folderId: FolderId.nullable().optional()
  })
)

/** Retired group-chat nesting; old clients may still send it, and it is ignored. */
export const BotSidebarGroupMoveParams = lazyZodSchema(() =>
  z.object({
    groupKey: EntryKey,
    parentKey: EntryKey.nullable()
  })
)
