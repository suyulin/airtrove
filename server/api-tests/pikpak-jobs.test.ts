import { env } from 'cloudflare:test'
import { createDeps } from '@server/composition'
import { episodeKey, seasonKey, seriesKey } from '@server/modules/library'
import { fulfilRequest } from '@server/modules/requests'
import { expect, it } from 'vitest'
import { insertRequest } from './request-rows'
import { apiFetch, createAuthedUser } from './storage-node'
import { addTmdbSource } from './tmdb-source'

it('claims a PikPak transfer once and fences late updates from a previous episode in D1', async () => {
  const { cookie, userId } = await createAuthedUser('pikpak-admin', 'admin')
  const created = await apiFetch('/api/storages', {
    cookie,
    method: 'POST',
    body: JSON.stringify({ kind: 'pikpak', name: 'PikPak', credentials: { personalAccessToken: 'test-only' } }),
  })
  expect(created.status).toBe(201)
  const storage = await created.json<{ id: string }>()
  await addTmdbSource()
  const deps = createDeps(env)
  const [, itemId] = await deps.libraryCatalog.describe({
    collection: 'tvshows',
    items: [
      { key: seriesKey(1), card: { title: 'Show' } },
      { key: seasonKey(1, 1), indexNumber: 1, card: { title: 'Season 1' } },
      { key: episodeKey(1, 1, 1), indexNumber: 1, parentIndexNumber: 1, card: { title: 'Pilot' } },
    ],
  })
  const requestId = crypto.randomUUID()
  await insertRequest({ id: requestId, userId, itemId, status: 'approved' }).run()
  const repo = deps.cloudJobs
  if (!repo) throw Error('Missing cloud jobs repository')
  const job = {
    requestId,
    storageId: storage.id,
    jobId: crypto.randomUUID(),
    state: {
      title: 'Show.S01E01',
      mediaKey: 'tmdb:tv:1',
      wanted: { seasonNumber: 1, episodeNumbers: [1] },
      hash: 'a'.repeat(40),
      parentId: 'incoming',
      startedAt: Date.now(),
      taskId: null,
      filed: 0,
    },
  }
  expect(await repo.claim(job)).toBe(true)
  expect(await repo.claim(job)).toBe(false)
  const submitted = { ...job, state: { ...job.state, taskId: 'task' } }
  await repo.save(submitted)
  expect(await repo.get(requestId)).toEqual(submitted)
  await repo.finish(job)
  const next = { ...job, jobId: crypto.randomUUID() }
  expect(await repo.claim(next)).toBe(true)
  await expect(repo.save(submitted)).rejects.toThrow()
  await repo.finish(job)
  expect(await repo.get(requestId)).toEqual(next)
  const drive = deps.storageGateways?.pikpak
  if (!drive) throw new Error('Missing PikPak gateway')
  const source = { id: 'video', path: 'Show.S01E01.mkv', parentId: 'incoming', sizeBytes: 123456789 }
  const targets: string[] = []
  deps.storageGateways = {
    ...deps.storageGateways,
    pikpak: {
      ...drive,
      pikpakCloud: () => ({
        async prepare() {
          throw new Error('Unexpected folder')
        },
        async submit() {
          throw new Error('Unexpected submission')
        },
        async inspect() {
          return [source]
        },
        async archive(_file, target) {
          targets.push(target)
        },
      }),
      async locateUpload(_config, key) {
        return targets.includes(key) ? key : null
      },
    },
  }
  Object.assign(deps.mediaProvider, { details: async () => ({ title: 'Show', aliases: [], releaseYear: '2026' }) })
  await fulfilRequest(deps, env, requestId)
  expect(targets).toHaveLength(1)
  expect(await deps.mediaFilesRepo.listByTitles('series', [1], 1)).toMatchObject([
    { episodeNumber: 1, storageId: storage.id },
  ])
  expect(await repo.get(requestId)).toBeNull()
  expect((await deps.requestsRepo.get(requestId))?.status).toBe('completed')
})
