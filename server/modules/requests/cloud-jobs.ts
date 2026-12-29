import type { CloudJob } from '@server/modules/acquisition'

export type { CloudJob }
export interface CloudJobs {
  get(requestId: string): Promise<CloudJob | null>
  claim(job: CloudJob): Promise<boolean>
  save(job: CloudJob): Promise<void>
  finish(job: CloudJob): Promise<void>
}
