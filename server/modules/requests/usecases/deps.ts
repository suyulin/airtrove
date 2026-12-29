import type { AcquisitionDeps } from '@server/modules/acquisition'
import type { Identity } from '@server/modules/identity'
import type { Notifications } from '@server/modules/notifications'
import type { Platform } from '@server/modules/platform'
import type { ShelfDeps } from '@server/modules/shelf'
import type { CloudJobs } from '../cloud-jobs'
import type { RequestsRepo } from '../ports'
import type { MediaKinds } from './kinds'

export type Deps = Platform &
  Identity &
  Notifications &
  ShelfDeps &
  AcquisitionDeps & {
    cloudJobs?: CloudJobs
    requestsRepo: RequestsRepo
    mediaKinds: MediaKinds
    requestFulfilmentQueue?: {
      enqueue(input: { requestId: string; directSong?: true }, delaySeconds?: number): Promise<void>
    }
  }
