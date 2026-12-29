import { z } from 'zod'
import type { CloudEpisodeFile, PikPakCloud, StorageConfig } from '../../ports'
import { DriveError } from './client'
import { confirmDriveV1, driveV1, driveV1Entry, pikpakDrive } from './pikpak'
import { driveContext, entries, fileName, folderId, named, splitKey } from './tree'

const id = driveV1Entry.shape.id
const task = z.object({ id, phase: z.string(), file_id: z.string().optional() })
const stored = driveV1Entry.extend({ parent_id: id, phase: z.literal('PHASE_TYPE_COMPLETE') })
const MAX_DEPTH = 16

export function pikpakCloud(config: StorageConfig): PikPakCloud {
  const context = driveContext(config, fetch)
  const drive = pikpakDrive(context)
  const api = driveV1(context)
  const read = async (fileId: string) => {
    const file = await api(`files/${id.parse(fileId)}`, stored)
    if (file.id !== fileId || file.trashed) throw new DriveError('invalid')
    return file
  }
  async function collect(parentId: string, rootId: string) {
    const root = await read(rootId)
    if (root.parent_id !== parentId) throw new DriveError('conflict')
    const files: CloudEpisodeFile[] = []
    const seen = new Set<string>()
    async function visit(folder: string, path: string, depth: number): Promise<void> {
      if (depth > MAX_DEPTH || seen.has(folder)) throw new DriveError('invalid')
      seen.add(folder)
      for (const entry of await entries(drive, folder)) {
        const child = `${path}/${entry.name}`
        if (entry.folder) await visit(entry.id, child, depth + 1)
        else files.push({ id: entry.id, parentId: folder, path: child, sizeBytes: entry.sizeBytes })
      }
    }
    const path = fileName(root.name)
    if (root.kind === 'drive#folder') await visit(root.id, path, 0)
    else {
      if (root.size == null) throw new DriveError('invalid')
      files.push({ id: root.id, parentId, path, sizeBytes: root.size })
    }
    return files
  }
  return {
    prepare: (jobId) => folderId(drive, `.airtrove-incoming/${id.parse(jobId)}`, true),
    async submit(parentId, infoHash) {
      if (!/^[a-f0-9]{40}$/i.test(infoHash)) throw new DriveError('invalid')
      try {
        const result = await api('files', z.object({ task }), {
          body: {
            kind: 'drive#file',
            parent_id: id.parse(parentId),
            upload_type: 'UPLOAD_TYPE_URL',
            url: { url: `magnet:?xt=urn:btih:${infoHash}` },
          },
        })
        return result.task.id
      } catch (error) {
        if (error instanceof DriveError && error.reason === 'authorization') return null
        throw error
      }
    },
    async inspect(parentId, taskId) {
      if (!taskId) {
        const results = await entries(drive, parentId)
        if (!results.length) return 'running'
        if (results.length !== 1) throw new DriveError('conflict')
        return collect(parentId, results[0].id)
      }
      const item = await api(`tasks/${id.parse(taskId)}`, task)
      if (item.id !== taskId) throw new DriveError('invalid')
      if (item.phase === 'PHASE_TYPE_ERROR') return 'failed'
      if (['PHASE_TYPE_RUNNING', 'PHASE_TYPE_PENDING'].includes(item.phase)) return 'running'
      if (item.phase !== 'PHASE_TYPE_COMPLETE' || !item.file_id) throw new DriveError('invalid')
      return collect(parentId, item.file_id)
    },
    async archive(source, target) {
      const { parent, name } = splitKey(target)
      const current = await read(source.id)
      if (current.kind !== 'drive#file' || current.size !== source.sizeBytes) throw new DriveError('conflict')
      const destination = await folderId(drive, parent, true)
      const other = named(await entries(drive, destination), name)
      if (other && other.id !== source.id) throw new DriveError('conflict')
      if (current.parent_id === destination && current.name === name) return
      if (current.parent_id !== source.parentId) throw new DriveError('conflict')
      if (current.name !== name) {
        if (current.name !== splitKey(source.path).name) throw new DriveError('conflict')
        await drive.rename({ id: source.id, name: current.name, folder: false, sizeBytes: source.sizeBytes }, name)
      }
      await api('files:batchMove', z.object({ task_id: z.string() }), {
        body: { ids: [source.id], to: { parent_id: destination } },
      })
      await confirmDriveV1(async () => {
        const moved = await read(source.id)
        return moved.parent_id === destination && moved.name === name && moved.size === source.sizeBytes
      })
    },
  }
}
