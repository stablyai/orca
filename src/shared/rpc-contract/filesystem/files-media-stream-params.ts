import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { FileOpen } from './files-target-params'
import { TerminalArtifactFile } from './files-terminal-artifact-params'

export const MediaStreamFile = lazyZodSchema(() => z.union([TerminalArtifactFile, FileOpen]))
