# A stone on Cloudflare

One shared text that every reader wears together, on Cloudflare's free
plan. One Durable Object per text; readers talk to it over a WebSocket.

## Deploy

```sh
cd packages/sandstone/worker
npm install
npx wrangler login
npx wrangler secret put TOKEN_SECRET   # any long random string: openssl rand -base64 32
npx wrangler secret put SEED_KEY       # a password for seeding texts
npx wrangler secret put STATS_KEY      # a password for reading stats (optional)
```

Set `ORIGINS` in `wrangler.jsonc` to your site, e.g. `"https://you.github.io"`,
then:

```sh
npx wrangler deploy
```

## The public snapshot

The stone also writes each text as it now is to an R2 bucket, `<name>.json`,
at most every 10 seconds while it changes. Anyone can read it; only the
Worker writes it. Pages show it first, and keep showing it, frozen, if the
Worker is down or out of free requests.

```sh
npx wrangler r2 bucket create sandstone
npx wrangler r2 bucket cors set sandstone --file r2-cors.json
npx wrangler r2 bucket domain add sandstone --domain sandstone.<your domain> --zone-id <zone id>
npx wrangler deploy
```

A custom domain needs the domain's DNS on Cloudflare. Until then,
`npx wrangler r2 bucket dev-url enable sandstone` gives a rate-limited
`r2.dev` address that works for a quiet page. Pass the address to the
component as `snapshot`.

## Use

```svelte
<Sandstone font="/sandstone/garamond" shared="https://sandstone-stone.<you>.workers.dev/s/ozymandias">
	…
</Sandstone>
```

Each name after `/s/` is its own text. Visit the page once yourself with
`?sandstone-seed=<SEED_KEY>` on the address: that seeds the stone with the
page's text. Until then, readers see the text unworn and wear nothing.
A text can be seeded only once.

That way the page carries the original, in its source and before the
stone's copy arrives. For text nobody should ever recover, ship the page
without its words and seed from your machine instead (arbourtrary.github.io
does this: `scripts/seed-sandstone.js` and `src/utils/sandstone-shell.js`).
A page never seeds a stone with text that has no letters in it.

Stats:

```sh
curl -H "authorization: Bearer <STATS_KEY>" https://…/s/ozymandias/stats
```

## Settings (`wrangler.jsonc` vars)

- `FASTEST`: the fewest minutes in which the whole text could ever wear
  away, however many come. Default 360. Lower lets busy hours wear it
  faster; higher makes an attack slower. Normal reading never meets it.
- `RATES`: how much each kind of attention wears.
- `READERS_PER_ADDRESS`: new readers an hour from one address before the
  rest count as one. Default 20.

## What it costs

Nothing, within the free plan: 100,000 requests a day. A reader costs one
request to arrive and about 36 an hour while the page is open, so the
plan covers about 2,700 reading hours a day. Past that, Cloudflare refuses
requests until midnight UTC: pages show the text and stop wearing it.

## Run it locally

```sh
cp .dev.vars.example .dev.vars
npx wrangler dev
```
