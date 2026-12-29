import { SaxesParser } from 'saxes'

const sources = new Map([
  ['yyets', ['人人影视', 'https://yyets.org/api/search', 'kw', yyets]],
  ['garden', ['Anime Garden', 'https://api.animes.garden/resources', 'search', garden]],
  ['anibt', ['AniBT', 'https://anibt.net/rss/magnets.xml', 'q', anibt]],
])

function yyets(body) {
  const data = JSON.parse(body)
  if (data.code !== 0) throw new Error('Search rejected')
  if (data.data.total === 0) return []
  return data.data.results.flatMap((row) =>
    row.links
      .filter((link) => link.type === 'magnet')
      .map((link) => ({ title: row.title, magnet: link.url, publishedAt: row.datetime })),
  )
}

function garden(body) {
  const data = JSON.parse(body)
  if (data.status !== 'OK') throw new Error('Search rejected')
  return data.resources.map((row) => ({
    title: row.title,
    magnet: row.magnet,
    size: row.size,
    publishedAt: row.createdAt,
  }))
}

function anibt(body) {
  const rows = []
  const xml = new SaxesParser()
  let item,
    text,
    channel = false
  xml.on('opentag', ({ name }) => {
    text = ''
    if (name === 'channel') channel = true
    if (name === 'item') item = {}
  })
  xml.on('text', (value) => {
    text += value
  })
  xml.on('closetag', ({ name }) => {
    if (!item) return
    if (name === 'title') item.title = text
    if (name === 'infohash') item.hash = text
    if (name === 'anibt:fileSize') item.size = Number(text)
    if (name === 'pubDate') item.publishedAt = text
    if (name === 'item') {
      rows.push(item)
      item = undefined
    }
  })
  xml.write(body).close()
  if (!channel) throw new Error('Expected RSS')
  return rows
}

function btih(row) {
  const raw = row.hash ?? /^magnet:\?xt=urn:btih:([a-z0-9]+)(?:&|$)/i.exec(row.magnet)?.[1]
  if (!raw) return
  if (/^[0-9a-f]{40}$/i.test(raw)) return raw.toLowerCase()
  if (!/^[a-z2-7]{32}$/i.test(raw)) return
  const bits = Array.from(raw.toUpperCase(), (c) =>
    'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0'),
  ).join('')
  return bits
    .match(/.{4}/g)
    .map((n) => Number.parseInt(n, 2).toString(16))
    .join('')
}

export function releases(source, body) {
  const items = new Map()
  for (const row of sources.get(source)[3](body)) {
    const id = btih(row)
    const title = row.title?.trim()
    if (!id || !title || title.length > 1000 || items.has(id)) continue
    const date = Date.parse(row.publishedAt)
    items.set(id, {
      id,
      title,
      protocol: 'torrent',
      size: Number.isSafeInteger(row.size) && row.size > 0 ? row.size : null,
      publishedAt: Number.isFinite(date) ? new Date(date).toISOString() : null,
      torrent: { infoHash: id, magnetUri: 'magnet:?xt=urn:btih:' + id },
    })
    if (items.size === 100) break
  }
  return { items: [...items.values()] }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    const [, source, action] = url.pathname.split('/')
    if (request.method !== 'GET' || !sources.has(source) || url.pathname !== '/' + source + '/' + action)
      return new Response(null, { status: 404 })
    const [name, base, param] = sources.get(source)
    if (action === 'manifest')
      return Response.json({
        id: 'top.aihaven.' + source,
        name,
        apiVersions: ['2026-12-20'],
        auth: 'bearer',
        protocols: ['torrent'],
        searches: { movie: ['q'], tv: ['q'] },
        reach: 'public',
      })
    if (action !== 'releases') return new Response(null, { status: 404 })
    if (!env.SEARCH_KEY || request.headers.get('Authorization') !== 'Bearer ' + env.SEARCH_KEY)
      return new Response(null, { status: 401 })
    const query = url.searchParams.get('q')?.trim()
    if (!query || query.length > 160) return new Response(null, { status: 400 })
    const upstream = new URL(base)
    upstream.searchParams.set(param, query)
    try {
      const response = await fetch(upstream, {
        signal: AbortSignal.timeout(25000),
        redirect: 'manual',
        cf: { cacheEverything: true, cacheTtlByStatus: { '200': 600, '400-599': -1 } },
      })
      if (!response.ok)
        return new Response('upstream ' + response.status, { status: response.status === 429 ? 429 : 502 })
      return Response.json(releases(source, await response.text()))
    } catch {
      return new Response('Invalid upstream response or timeout', { status: 502 })
    }
  },
}
