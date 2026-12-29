import type { createDb } from '@server/db/client'
import { requests } from '@server/db/schema'
import { StaleWriteError } from '@server/kernel/errors'
import { and, eq, isNull, sql } from 'drizzle-orm'
import type { CloudJob, CloudJobs } from '../cloud-jobs'

export function createCloudJobs(db: ReturnType<typeof createDb>): CloudJobs {
  const active = (requestId: string) =>
    and(eq(requests.id, requestId), eq(requests.status, 'approved'), isNull(requests.deletedAt))
  const owns = (job: CloudJob) =>
    and(active(job.requestId), sql`json_extract(${requests.pikpakTransferJson}, '$.jobId') = ${job.jobId}`)
  return {
    async get(requestId) {
      const row = await db
        .select({ transfer: requests.pikpakTransferJson })
        .from(requests)
        .where(active(requestId))
        .get()
      return row?.transfer ? JSON.parse(row.transfer) : null
    },
    async claim(job) {
      const rows = await db
        .update(requests)
        .set({ pikpakTransferJson: JSON.stringify(job) })
        .where(and(active(job.requestId), isNull(requests.pikpakTransferJson)))
        .returning({ id: requests.id })
      return rows.length === 1
    },
    async save(job) {
      const updated = await db
        .update(requests)
        .set({ pikpakTransferJson: JSON.stringify(job) })
        .where(owns(job))
        .returning({ id: requests.id })
      if (!updated.length) throw new StaleWriteError()
    },
    async finish(job) {
      await db.update(requests).set({ pikpakTransferJson: null }).where(owns(job))
    },
  }
}
