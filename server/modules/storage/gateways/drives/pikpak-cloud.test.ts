import { afterEach, expect, it, vi } from 'vitest'
import type { StorageConfig } from '../../ports'
import { pikpakCloud } from './pikpak-cloud'

const phase = 'PHASE_TYPE_COMPLETE'
const file = { id: 'file', name: 'Show.S01E01.mp4', kind: 'drive#file', size: '5001', phase, parent_id: 'incoming' }
const folder = { id: 'series', name: 'Shows', kind: 'drive#folder', phase, parent_id: 'incoming' }
const source = { id: 'file', path: file.name, sizeBytes: 5001, parentId: 'incoming' }
const target = 'Shows/S01E01.mp4'
function session(...responses: unknown[]) {
  const send = vi.fn(async (_url: string, _init: RequestInit) => {
    if (!responses.length) throw new Error('Unexpected call')
    return Response.json(responses.shift())
  })
  vi.stubGlobal('fetch', send)
  const cloud = pikpakCloud({ kind: 'pikpak', credentials: { driveSession: 'test-only' } } as StorageConfig)
  return { cloud, send }
}
afterEach(() => vi.unstubAllGlobals())
it('submits a bare BTIH and polls only the returned task', async () => {
  const { cloud, send } = session(
    { task: { id: 'task', phase: 'PHASE_TYPE_RUNNING' } },
    { id: 'task', phase, file_id: 'file' },
    file,
  )
  const hash = 'a'.repeat(40)
  const id = await cloud.submit('incoming', hash)
  expect(JSON.parse(String(send.mock.calls[0][1].body))).toEqual({
    kind: 'drive#file',
    parent_id: 'incoming',
    upload_type: 'UPLOAD_TYPE_URL',
    url: { url: `magnet:?xt=urn:btih:${hash}` },
  })
  expect(await cloud.inspect('incoming', id)).toEqual([source])
  expect(send.mock.calls[1][0]).toBe('https://api-drive.mypikpak.com/drive/v1/tasks/task')
})
it('distinguishes explicit credential rejection from an uncertain submission', async () => {
  const { cloud } = session({ error_code: 16 })
  expect(await cloud.submit('incoming', 'a'.repeat(40))).toBeNull()
  await expect(cloud.submit('incoming', 'a'.repeat(40))).rejects.toMatchObject({ reason: 'unavailable' })
})
it('lists a season pack by task root with per-file parent IDs', async () => {
  const { cloud } = session(
    { id: 'task', phase, file_id: 'series' },
    folder,
    { files: [file], next_page_token: 'next' },
    { files: [] },
  )
  expect(await cloud.inspect('incoming', 'task')).toEqual([
    { ...source, parentId: 'series', path: `Shows/${file.name}` },
  ])
})
it('rejects a task from outside the isolated folder', async () => {
  const { cloud } = session({ id: 'task', phase, file_id: 'file' }, file)
  await expect(cloud.inspect('another', 'task')).rejects.toMatchObject({ reason: 'conflict' })
})
it('does not overwrite another object with the same destination name', async () => {
  const { cloud, send } = session(
    file,
    { files: [folder] },
    { files: [{ ...file, name: 'S01E01.mp4', id: 'different' }] },
  )
  await expect(cloud.archive(source, target)).rejects.toMatchObject({ reason: 'conflict' })
  expect(send.mock.calls.every(([, opts]) => opts.method === 'GET')).toBe(true)
})
it('confirms a move by file ID and replays without writing twice', async () => {
  const moved = { ...file, name: 'S01E01.mp4', parent_id: 'series' }
  const { cloud, send } = session(
    file,
    { files: [folder] },
    { files: [] },
    moved,
    { task_id: 'move' },
    moved,
    moved,
    { files: [folder] },
    { files: [moved] },
  )
  await cloud.archive(source, target)
  await cloud.archive(source, target)
  expect(
    send.mock.calls.filter(([, opts]) => opts.method !== 'GET').map(([, opts]) => JSON.parse(String(opts.body))),
  ).toEqual([{ name: moved.name }, { ids: ['file'], to: { parent_id: 'series' } }])
})
