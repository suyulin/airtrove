import assert from 'node:assert/strict'
import test from 'node:test'
import worker, { releases } from './worker.mjs'

test('only valid distinct magnets survive mixed links', () => {
  const hash = 'a'.repeat(40)
  const link = { type: 'magnet', url: 'magnet:?xt=urn:btih:' + hash }
  const links = [
    link,
    link,
    { type: 'magnet', url: 'magnet:?xt=urn:btih:bad' },
    { type: 'share', url: 'https://example.org' },
  ]
  const { items } = releases('yyets', JSON.stringify({ code: 0, data: { results: [{ title: '片名', links }] } }))
  assert.equal(items.length, 1)
  assert.equal(items[0].torrent.magnetUri, link.url)
})

test('garden base32 becomes hex', () => {
  const resources = [{ title: '标题', magnet: 'magnet:?xt=urn:btih:ABCDEFGHIJKLMNOPQRSTUVWXYZ234567' }]
  assert.equal(
    releases('garden', JSON.stringify({ status: 'OK', resources })).items[0].id,
    '00443214c74254b635cf84653a56d7c675be77df',
  )
})

test('AniBT reads item fields, rejects non-feed bodies', () => {
  const { items } = releases(
    'anibt',
    '<rss><channel><item><title>A &amp; B</title><torrent><infohash>' +
      'f'.repeat(40) +
      '</infohash></torrent></item></channel></rss>',
  )
  assert.equal(items[0].title, 'A & B')
  assert.throws(() => releases('anibt', '<html/>'))
})

test('only manifest is public, missing secret fails closed', async () => {
  const call = async (action, env) =>
    (await worker.fetch(new Request('https://example.org/garden/' + action), env)).status
  assert.equal(await call('manifest', {}), 200)
  assert.equal(await call('releases?q=test', {}), 401)
  assert.equal(await call('releases?q=test', { SEARCH_KEY: 'configured' }), 401)
})

test('YYeTs omits results on zero matches', () => {
  assert.deepEqual(releases('yyets', '{"code":0,"data":{"total":0}}'), { items: [] })
})
