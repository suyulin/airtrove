import { ResourceConflictError } from '@server/kernel/errors'
import {
  type CloudEpisodeFile,
  libraryRoot,
  requireStorageGateway,
  resolveStorageConfig,
  type StorageConfig,
  type StorageRecord,
} from '@server/modules/storage'
import type { WantedEpisodes } from '@shared/types/acquisition'
import { planArchive } from './archive'
import type { Deps } from './deps'
import { archiveSubject } from './kinds'
export type PikPakDestination = Pick<StorageRecord, 'id' | 'name' | 'kind' | 'capacityBytes'>
export interface PlannedEpisode {
  source: CloudEpisodeFile
  target: string
  name: string
  episode: number
  contentType: string
  fileIdx: number
}
export interface CloudJob {
  requestId: string
  storageId: string
  jobId: string
  state: {
    mediaKey: string
    title: string
    wanted: WantedEpisodes
    hash: string
    parentId: string
    startedAt: number
    taskId: string | null
    files?: PlannedEpisode[]
    filed: number
  }
}
export async function openPikPakDrive(deps: Deps, secret: string, storageId: string) {
  const { config } = await resolveStorageConfig(deps, secret, storageId)
  const factory = requireStorageGateway(deps, config.kind).pikpakCloud
  if (config.kind !== 'pikpak' || !factory) throw new ResourceConflictError('PikPak storage unavailable.')
  return { cloud: factory(config), config }
}

export async function planPikPakEpisodes(
  deps: Deps,
  job: CloudJob,
  config: StorageConfig,
  files: CloudEpisodeFile[],
): Promise<PlannedEpisode[]> {
  const { mediaKey, title, wanted } = job.state
  const dirs = config.options.directories
  const work = await archiveSubject(
    deps.mediaKinds.acquisition,
    deps,
    { id: job.jobId, resourceKey: mediaKey, spec: { title, episodes: wanted } },
    dirs,
  )
  if (work.kind !== 'series') throw new ResourceConflictError('Expected a TV season.')
  const { placements } = planArchive(
    files.map((file, fileIdx) => ({ path: file.path, sizeBytes: file.sizeBytes, fileIdx })),
    work,
    dirs,
  )
  return placements.map((p) => {
    if (p.fileIdx === null || p.episodeNumber === undefined || !wanted.episodeNumbers.includes(p.episodeNumber))
      throw new ResourceConflictError('Unexpected episode.')
    return {
      source: files[p.fileIdx],
      episode: p.episodeNumber,
      fileIdx: p.fileIdx,
      name: p.fileName,
      contentType: p.contentType,
      target: [libraryRoot(config), p.path].filter(Boolean).join('/'),
    }
  })
}
