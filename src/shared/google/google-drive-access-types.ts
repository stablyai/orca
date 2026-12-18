import type { DriveFileSummary } from './google-files-types'

export type DrivePermission = {
  id: string
  type: string
  role: string
  emailAddress?: string
  domain?: string
  displayName?: string
  allowFileDiscovery?: boolean
  deleted?: boolean
  permissionDetails?: { inherited?: boolean; inheritedFrom?: string; role?: string }[]
}

export type DrivePermissionsView = {
  account: string
  ref: string
  file: DriveFileSummary
  permissions: DrivePermission[]
  nextPageToken?: string
}

export type DrivePermissionWriteView = {
  account: string
  file: DriveFileSummary
  permission: DrivePermission
  done: string
}
