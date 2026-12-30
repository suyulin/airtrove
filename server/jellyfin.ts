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
    return infuseResponse(request, url.pathname, await jellyfinApp.fetch(request, env, ctx))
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

const itemImage = /^\/jellyfin\/items\/[^/]+\/images\/[^/]+(?:\/\d+)?$/i
const seriesData = /^\/jellyfin\/(?:shows\/[^/]+\/(?:seasons|episodes)|items\/[^/]+)$/i
const artworkPath = /^\/t\/p\/(?:w342|w500|w780|w1280)\/[a-z0-9_-]+\.(?:jpg|png|webp)$/i

async function artwork(response: Response): Promise<Response> {
  const location = response.headers.get('Location')
  if (!location || !URL.canParse(location)) return response
  const url = new URL(location)
  if (
    url.origin !== 'https://image.tmdb.org' ||
    !artworkPath.test(url.pathname) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    return response
  const image = await fetch(url, { redirect: 'manual' })
  const type = image.headers.get('Content-Type')
  if (image.status !== 200 || !type || !/^image\/(jpeg|png|webp)(;|$)/i.test(type)) {
    await image.body?.cancel()
    return new Response('Artwork unavailable', { status: image.status === 404 ? 404 : 502 })
  }
  return new Response(image.body, {
    headers: { 'Content-Type': type, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff' },
  })
}

interface DatedItem {
  PremiereDate?: string
}

export async function infuseResponse(request: Request, path: string, response: Response): Promise<Response> {
  if (request.method !== 'GET' || !/^Infuse(?:-Direct)?\//i.test(request.headers.get('User-Agent') ?? ''))
    return response
  if (response.status === 302 && itemImage.test(path)) return artwork(response)
  if (
    response.status !== 200 ||
    !seriesData.test(path) ||
    !response.headers.get('content-type')?.includes('application/json')
  )
    return response
  const data = await response.json<DatedItem & { Items?: DatedItem[] }>()
  for (const item of data.Items ?? [data]) {
    if (item.PremiereDate && /^\d{4}-\d{2}-\d{2}$/.test(item.PremiereDate)) item.PremiereDate += 'T00:00:00.000Z'
  }
  return Response.json(data, { headers: { 'Cache-Control': 'private, no-store' } })
}
