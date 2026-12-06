# social-scrobble

> [!IMPORTANT]
> You need [Last.fm Pro](https://www.last.fm/pro). Since 1 December 2026, the API key only works if your Last.fm account has an active Pro subscription. Without it, the weekly run fails with “Pro Required”. See the [announcement](https://support.last.fm/t/api-keys-will-require-pro-from-1st-december/121030).

Posts your top 5 Last.fm artists of the last 7 days to Mastodon and Bluesky:

> ♫ My Top 5 #lastfm artists: Oneohtrix Point Never (51), Clark (42), Caterina Barbieri (33), Broadcast (27), James Holden (22)

## Usage

```yaml
on:
  schedule:
    - cron: "0 8 * * 1" # Monday 08:00: the week from Monday to Sunday
      timezone: Europe/Berlin # optional, any IANA name; UTC otherwise

jobs:
  post:
    runs-on: ubuntu-latest
    steps:
      - uses: idleberg/social-scrobble@v1
        with:
          lastfm-api-key: ${{ secrets.LASTFM_API_KEY }}
          lastfm-user: ${{ vars.LASTFM_USER }}
          mastodon-instance: ${{ vars.MASTODON_INSTANCE }}
          mastodon-token: ${{ secrets.MASTODON_TOKEN }}
          bluesky-handle: ${{ vars.BLUESKY_HANDLE }}
          bluesky-app-password: ${{ secrets.BLUESKY_APP_PASSWORD }}
```

The week is the 7 days before the run, so the day you schedule decides where it ends. For weeks ending on Saturday, run on Sunday (`'0 8 * * 0'`).

Set only the inputs for the platforms you use; a platform without credentials is skipped. If one platform fails, the other still posts and the run fails.

| Input                  | Where to get it                                                                                                                                   |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lastfm-api-key`       | [last.fm/api/account/create](https://www.last.fm/api/account/create)                                                                              |
| `lastfm-user`          | Your Last.fm username                                                                                                                             |
| `mastodon-instance`    | e.g. `https://mastodon.social`                                                                                                                    |
| `mastodon-token`       | Your instance → Preferences → Development → New application, scope `write:statuses`. Name it `social-scrobble`: posts show "via social-scrobble". |
| `bluesky-handle`       | e.g. `you.bsky.social`                                                                                                                            |
| `bluesky-app-password` | bsky.app → Settings → Privacy and security → App passwords                                                                                        |
| `dry-run`              | `true` prints the post without publishing it                                                                                                      |

The post text is available as the `message` output, also on dry runs (empty for a week without scrobbles). `mastodon_link` and `bluesky_link` link to the published posts (empty for a platform that was skipped or failed):

```yaml
      - id: scrobble
        uses: idleberg/social-scrobble@v1
        with:
          # …
      - run: echo "$MESSAGE" >> "$GITHUB_STEP_SUMMARY"
        env:
          MESSAGE: ${{ steps.scrobble.outputs.message }}
```

GitHub disables scheduled workflows after 60 days without repository activity; re-enable it from the Actions tab when that happens.

## Development

```sh
pnpm install
pnpm test
pnpm typecheck
```
