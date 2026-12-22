import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { WorktreeSelector } from './files-target-params'
import { FileChunkRange, fileStreamRange } from './files-params'

export const TerminalArtifactFile = lazyZodSchema(() =>
  WorktreeSelector.extend({
    grantId: z
      .unknown()
      .transform((v) => (typeof v === 'string' ? v : ''))
      .pipe(z.string().min(1, 'Missing terminal artifact grant')),
    absolutePath: z
      .unknown()
      .transform((v) => (typeof v === 'string' ? v : ''))
      .pipe(z.string().min(1, 'Missing terminal artifact path'))
  })
)

export const TerminalArtifactFileWrite = lazyZodSchema(() =>
  TerminalArtifactFile.extend({
    content: z
      .unknown()
      .refine((v): v is string => typeof v === 'string', { message: 'Missing file content' })
  })
)

export const TerminalArtifactFileChunk = lazyZodSchema(() =>
  TerminalArtifactFile.extend(FileChunkRange)
)

export const TerminalArtifactFileStream = lazyZodSchema(() =>
  TerminalArtifactFile.extend(fileStreamRange())
)
