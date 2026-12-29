import { generateUuidV7 } from '@server/kernel/domain/uuidv7'
import { ResourceConflictError } from '@server/kernel/errors'
import {
  assertStorageHasRoom,
  downloadArchived,
  openPikPakDrive,
  type PikPakDestination,
  planPikPakEpisodes,
  REFUSAL_LASTS_MS,
} from '@server/modules/acquisition'
import { releaseMagnet } from '@shared/fulfilment-rules'
import { parseTmdbMediaKey } from '@shared/media-key'
import type { WantedEpisodes } from '@shared/types/acquisition'
import type { CloudJob } from '../cloud-jobs'
import type { Deps } from './deps'
import type { Found, FulfilmentOutcome, FulfilmentRun } from './kinds'
import { notifyRequestEpisode } from './notifications'

const POLL_SECONDS = 90
const LEASE_MS = 5 * 60_000
const MAX_WAIT_MS = 24 * 60 * 60_000
const BATCH = 3
const CONTINUE_SECONDS = 10

async function later(deps: Deps, run: FulfilmentRun, seconds = POLL_SECONDS): Promise<FulfilmentOutcome> {
  await run.note({
    fulfilment: null,
    fulfilmentMessage: null,
    lastSearchedAt: run.now,
    nextSearchAt: run.now + seconds * 1000,
  })
  await deps.requestFulfilmentQueue?.enqueue({ requestId: run.request.id }, seconds)
  return { kind: 'skipped' }
}

export async function startPikPakEpisodes(
  deps: Deps,
  run: FulfilmentRun,
  storage: PikPakDestination,
  found: Found,
  wanted: WantedEpisodes,
): Promise<FulfilmentOutcome> {
  const jobs = deps.cloudJobs
  const pick = found.outcome.choice
  if (!jobs || !pick) throw new ResourceConflictError('No PikPak release.')
  const hash = pick.resolvedMagnet
    ? /[?&]xt=urn:btih:([a-f0-9]{40})(?:&|$)/i.exec(pick.resolvedMagnet)?.[1]
    : releaseMagnet(pick.release)?.infoHash
  if (!hash) throw new ResourceConflictError('A magnet is required for PikPak.')
  await assertStorageHasRoom(deps, run.env, storage, pick.release.size)
  const { cloud } = await openPikPakDrive(deps, run.env.connectorCredentialsSecret, storage.id)
  const jobId = generateUuidV7(run.now)
  const current = await deps.requestsRepo.get(run.request.id)
  if (current?.status !== 'approved' || current.updatedAt !== run.request.updatedAt) return { kind: 'skipped' }
  const parentId = await cloud.prepare(jobId)
  const job: CloudJob = {
    requestId: run.request.id,
    storageId: storage.id,
    jobId,
    state: {
      title: pick.release.title,
      mediaKey: run.request.mediaKey,
      wanted,
      hash,
      parentId,
      taskId: null,
      startedAt: run.now,
      filed: 0,
    },
  }
  if (!(await jobs.claim(job))) return { kind: 'skipped' }
  await run.note({
    fulfilment: null,
    fulfilmentMessage: null,
    lastSearchedAt: run.now,
    nextSearchAt: run.now + POLL_SECONDS * 1000,
  })
  job.state.taskId = await cloud.submit(parentId, hash)
  if (!job.state.taskId) {
    await jobs.finish(job)
    return run.settle({ kind: 'failed', message: 'start-failed' }, null)
  }
  await jobs.save(job)
  await deps.requestFulfilmentQueue?.enqueue({ requestId: job.requestId }, POLL_SECONDS)
  return { kind: 'started', downloadIds: [], transferIds: [jobId] }
}

export async function resumePikPakEpisodes(deps: Deps, run: FulfilmentRun): Promise<FulfilmentOutcome | null> {
  const jobs = deps.cloudJobs
  if (!jobs || run.request.seasonNumber === null || !(await jobs.get(run.request.id))) return null
  const key = `pikpak:${run.request.id}`
  const owner = crypto.randomUUID()
  if (!(await deps.leases.acquire(key, owner, run.now, run.now + LEASE_MS))) return { kind: 'skipped' }
  try {
    const job = await jobs.get(run.request.id)
    if (!job) return null
    const state = job.state
    const media = parseTmdbMediaKey(state.mediaKey)
    if (
      media?.kind !== 'tv' ||
      state.mediaKey !== run.request.mediaKey ||
      state.wanted.seasonNumber !== run.request.seasonNumber
    )
      throw new ResourceConflictError('Season changed.')
    const { cloud, config } = await openPikPakDrive(deps, run.env.connectorCredentialsSecret, job.storageId)
    if (!state.files) {
      const result = await cloud.inspect(state.parentId, state.taskId)
      if (result === 'running' && run.now - state.startedAt < MAX_WAIT_MS) return await later(deps, run)
      if (result === 'running') return await run.settle({ kind: 'failed', message: 'start-failed' }, null)
      if (result !== 'failed') state.files = await planPikPakEpisodes(deps, job, config, result)
      if (!state.files?.length) {
        await deps.releaseRefusalsRepo.record({
          requestId: job.requestId,
          mediaKey: state.mediaKey,
          releaseKey: state.hash.toLowerCase(),
          reason: result === 'failed' ? 'source-refused' : 'no-matching-files',
          fake: null,
          expiresAt: run.now + REFUSAL_LASTS_MS,
        })
        await jobs.finish(job)
        return await run.settle(
          { kind: 'failed', message: result === 'failed' ? 'start-failed' : 'filing-failed' },
          run.now + run.interval,
        )
      }
      await jobs.save(job)
    }
    for (let count = 0; state.filed < state.files.length && count < BATCH; count++) {
      const file = state.files[state.filed]
      await cloud.archive(file.source, file.target)
      await deps.events.publish(
        downloadArchived({
          downloadId: job.jobId,
          mediaKey: state.mediaKey,
          releaseTitle: state.title,
          infoHash: state.hash,
          storageId: job.storageId,
          objectKey: file.target,
          fileName: file.name,
          contentType: file.contentType,
          sizeBytes: file.source.sizeBytes,
          fileIdx: file.fileIdx,
          category: null,
        }),
      )
      state.filed++
      await jobs.save(job)
    }
    if (state.filed < state.files.length) return await later(deps, run, CONTINUE_SECONDS)
    const held = await deps.mediaFilesRepo.listByTitles('series', [media.tmdbId], state.wanted.seasonNumber)
    if (!state.files.every((f) => held.some((h) => h.episodeNumber === f.episode))) {
      if (run.now - state.startedAt >= MAX_WAIT_MS)
        return await run.settle({ kind: 'failed', message: 'filing-failed' }, null)
      return await later(deps, run)
    }
    await jobs.finish(job)
    if (!(await run.completeIfHeld())) {
      await later(deps, run, CONTINUE_SECONDS)
      await notifyRequestEpisode(deps, run.request, state.title)
    }
    return { kind: 'skipped' }
  } finally {
    await deps.leases.release(key, owner, Date.now())
  }
}
