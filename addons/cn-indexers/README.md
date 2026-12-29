# Chinese-language Anynab sources

This standalone Cloudflare Worker exposes three independent addon URLs under
`/yyets`, `/garden`, and `/anibt`. Each has a public manifest and requires a
bearer token for searches. It forwards the search text to the selected public
[YYeTs](https://yyets.org/guide), [Anime Garden](https://animes.garden/docs/api)
or [AniBT](https://wiki.anibt.net/docs/open-api/rss-magnets) endpoint. Upstream
responses may be cached for ten minutes. Only BitTorrent v1 magnets are returned.
A valid hash does not guarantee availability or matching episode metadata.

From the repository root run `node --test addons/cn-indexers/worker.test.mjs`.
Deploy with `pnpm exec wrangler deploy --config addons/cn-indexers/wrangler.toml --secrets-file /path/to/private.json`.
Keep the JSON file outside the repository with a random high-entropy string
under the key `SEARCH_KEY`. Add each base URL in Airtrove as an Anynab addon
with that string as the API key. Leave private network trust disabled.
