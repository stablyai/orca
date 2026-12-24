import type { LocalFileAccess } from '../file-access/local-file-access'
import type { SshMutationExpectation } from '../remote-runtime/ssh/ssh-types'
import type { FileWriteDiskPrecondition } from './file-write-disk-precondition'

export type TextFileWriteRequest = {
  filePath: string
  content: string
  connectionId?: string
  access?: LocalFileAccess
  diskPrecondition?: FileWriteDiskPrecondition
  includeFileIdentity?: boolean
} & SshMutationExpectation
