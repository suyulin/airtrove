import { afterEach, expect, it, vi } from 'vitest'
import { infuseResponse } from './jellyfin'

const client = new Request('https://example.org/jellyfin', { headers: { 'User-Agent': 'Infuse-Direct/8.5.13' } })
const path = '/jellyfin/Items/item/Images/Primary'
const url = 'https://image.tmdb.org/t/p/w780/poster.jpg'
afterEach(() => {
  vi.unstubAllGlobals()
})
it('delivers TMDB artwork without forwarding credentials or following redirects', async () => {
  const load = vi.fn(async () => new Response('image', { headers: { 'Content-Type': 'image/jpeg' } }))
  vi.stubGlobal('fetch', load)
  const result = await infuseResponse(client, path, Response.redirect(url))
  expect(await result.text()).toBe('image')
  expect(load).toHaveBeenCalledWith(new URL(url), { redirect: 'manual' })
})
it('does not proxy arbitrary origins, stream redirects or non-image content', async () => {
  const load = vi.fn(async () => new Response('html'))
  vi.stubGlobal('fetch', load)
  for (const [route, dest] of [
    [path, url.replace('.org', '.org.example.com')],
    [path, `${url}?secret=1`],
    ['/jellyfin/Videos/id/stream', url],
  ]) {
    const r = Response.redirect(dest)
    expect(await infuseResponse(client, route, r)).toBe(r)
  }
  expect(load).not.toHaveBeenCalled()
  expect((await infuseResponse(client, path, Response.redirect(url))).status).toBe(502)
})
it.each(['Seasons', 'Episodes'])('formats date-only %s while preserving absent and full dates', async (name) => {
  const route = `/jellyfin/Shows/id/${name}`
  const iso = '2026-12-07T00:00:00.000Z'
  const data = { Items: [{ PremiereDate: '2026-12-07' }, {}, { PremiereDate: iso }], TotalRecordCount: 3 }
  const res = await infuseResponse(client, route, Response.json(data))
  expect(await res.json()).toEqual({ ...data, Items: [{ PremiereDate: iso }, {}, { PremiereDate: iso }] })
  const error = new Response(null, { status: 401 })
  expect(await infuseResponse(client, route, error)).toBe(error)
  const standard = Response.json(data)
  expect(await infuseResponse(new Request(client.url), route, standard)).toBe(standard)
})
