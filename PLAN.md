# Weekly Last.fm Top 5 → Bluesky + Mastodon (GitHub Action)

## Context
Each week, post your top 5 Last.fm artists to Bluesky and Mastodon, run by a scheduled GitHub Action. There's no existing code; this is a new repo.

Post format:
`♫ My Top 5 #lastfm artists: David Bowie (51), eRikm (16), The Future Sound of London (13), Vincent Gallo (11), S.O.D. (10)`

## How it works
1. **Trigger**: `schedule` cron (e.g. Monday 08:00 UTC), plus `workflow_dispatch` so you can run it by hand.
2. **Fetch**: `GET https://ws.audioscrobbler.com/2.0/?method=user.gettopartists&user=$LASTFM_USER&period=7day&limit=5&api_key=$LASTFM_API_KEY&format=json`
   → `topartists.artist[]` with `name` and `playcount`.
3. **Format**: `artists.map(a => `${a.name} (${a.playcount})`).join(', ')`, with the prefix added.
4. **Mastodon**: `POST {instance}/api/v1/statuses` with `Authorization: Bearer <token>` and body `status=<text>`.
5. **Bluesky**:
   - `POST https://bsky.social/xrpc/com.atproto.server.createSession` `{identifier, password}` → `accessJwt`, `did`
   - `POST /xrpc/com.atproto.repo.createRecord` with `{repo: did, collection: "app.bsky.feed.post", record: {$type, text, createdAt, facets}}`
   - `#lastfm` only becomes a clickable tag if you add a **facet**: `{index: {byteStart, byteEnd}, features: [{$type: "app.bsky.richtext.facet#tag", tag: "lastfm"}]}`. Offsets are UTF-8 **byte** offsets, so `♫` counts as 3 bytes. Compute them with `Buffer.byteLength`.

## Files
- `post.mjs`: about 40 lines, Node 20+ with built-in `fetch`, **no dependencies** (no `package.json` needed).
- `.github/workflows/weekly.yml`: checkout, `actions/setup-node@v4` (node 22), `node post.mjs` with the secrets set as env vars.

The script exits non-zero if either platform fails, so the run shows up red. It posts to Mastodon first, then Bluesky. Each call is independent, so if one fails the other still goes out.

## Secrets (repo → Settings → Secrets and variables → Actions)
| Name | Where to get it |
|---|---|
| `LASTFM_API_KEY` | last.fm/api/account/create (read-only key; no shared secret or session needed) |
| `LASTFM_USER` | your username (can be a plain *variable* instead of a secret) |
| `BLUESKY_HANDLE` | e.g. `you.bsky.social` |
| `BLUESKY_APP_PASSWORD` | bsky.app → Settings → Privacy and security → App passwords (never your main password) |
| `MASTODON_INSTANCE` | e.g. `https://mastodon.social` (can be a variable) |
| `MASTODON_TOKEN` | your instance → Preferences → Development → New application (name it `action-scrobble`; posts show "via action-scrobble"), scope `write:statuses` only → "Your access token" |

## Gotchas
- GitHub **disables cron workflows after 60 days with no repo activity**. You'll get an email and have to re-enable the workflow; that's the cheapest fix.
- Bluesky's limit is 300 graphemes and Mastodon's is 500. Five artist names fit unless they're absurdly long, so there's no truncation (skipped).
- Cron times are UTC and can run a few minutes late.

## Verification
- Run locally with a `DRY_RUN=1` env var that only prints the text, then run it for real with the env vars exported.
- Push, then trigger with `workflow_dispatch` from the Actions tab. Check both profiles, and confirm `#lastfm` is clickable on Bluesky.
