import { createJellyfinApp } from '@tftt/airfin-core'
import { createJellyfinDeps } from './composition'
import type { Env } from './env'
import { jellyfinWebNotice } from './jellyfin-web-notice'

export const JELLYFIN_BASE_PATH = '/jellyfin'

const jellyfinApp = createJellyfinApp({
  basePath: JELLYFIN_BASE_PATH,
  resolveDeps: (c) => createJellyfinDeps(c.env as Env),
})

export function isJellyfinPath(pathname: string): boolean {
  return pathname.toLowerCase() === JELLYFIN_BASE_PATH || pathname.toLowerCase().startsWith(`${JELLYFIN_BASE_PATH}/`)
}

const JELLYFIN_WEB_PATH = `${JELLYFIN_BASE_PATH}/web/`

export function jellyfinWebResponse(request: Request): Response | null {
  if (request.method !== 'GET' && request.method !== 'HEAD') return null
  const url = new URL(request.url)
  const pathname = url.pathname.toLowerCase()
  if (
    pathname === JELLYFIN_BASE_PATH ||
    pathname === `${JELLYFIN_BASE_PATH}/` ||
    pathname === `${JELLYFIN_BASE_PATH}/web`
  ) {
    return Response.redirect(new URL(JELLYFIN_WEB_PATH, url).toString(), 302)
  }
  if (pathname === JELLYFIN_WEB_PATH || pathname === `${JELLYFIN_WEB_PATH}index.html`) {
    return jellyfinWebNotice(request, `${url.origin}${JELLYFIN_BASE_PATH}`)
  }
  return null
}

interface LibraryView {
  Id: string
  Name: string
  CollectionType: string | null
}

export async function serveJellyfin(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.pathname.toLowerCase() !== `${JELLYFIN_BASE_PATH}/userviews/groupingoptions`) {
    return jellyfinApp.fetch(request, env, ctx)
  }
  url.pathname = `${JELLYFIN_BASE_PATH}/UserViews`
  const response = await jellyfinApp.fetch(new Request(url, request), env, ctx)
  if (!response.ok) return response
  const { Items } = await response.json<{ Items: LibraryView[] }>()
  const options = Items.filter(
    ({ CollectionType }) => CollectionType === 'movies' || CollectionType === 'tvshows' || CollectionType === null,
  )
    .map(({ Id, Name }) => ({ Id, Name }))
    .sort((a, b) => a.Name.localeCompare(b.Name))
  return Response.json(options, { headers: { 'Cache-Control': 'private, no-store' } })
}
