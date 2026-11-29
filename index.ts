import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';

export type Artist = { name: string; playcount: string };

const TAG = '#lastfm';

export function buildPost(artists: Artist[]) {
	const prefix = `♫ My Top ${artists.length} `;
	const list = artists.map((a) => `${a.name} (${a.playcount})`).join(', ');
	const byteStart = Buffer.byteLength(prefix);
	return {
		text: `${prefix}${TAG} artists: ${list}`,
		facets: [
			{
				index: { byteStart, byteEnd: byteStart + Buffer.byteLength(TAG) },
				features: [{ $type: 'app.bsky.richtext.facet#tag', tag: TAG.slice(1) }],
			},
		],
	};
}

export type Inputs = {
	lastfmApiKey: string;
	lastfmUser: string;
	blueskyHandle?: string;
	blueskyAppPassword?: string;
	mastodonInstance?: string;
	mastodonToken?: string;
	dryRun?: boolean;
};

const BSKY = 'https://bsky.social/xrpc';

async function call(fetch: typeof globalThis.fetch, url: string, init?: RequestInit) {
	const res = await fetch(url, init);
	if (!res.ok) throw new Error(`${init?.method ?? 'GET'} ${url.split('?')[0]}: ${res.status} ${await res.text()}`);
	return res.json();
}

function post(body: unknown, token?: string): RequestInit {
	return {
		method: 'POST',
		headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
		body: JSON.stringify(body),
	};
}

/** Posts the weekly top artists; `ok` is false if any configured platform failed, `text` is the post. */
export async function run(inputs: Inputs, fetch = globalThis.fetch): Promise<{ ok: boolean; text?: string }> {
	const query = new URLSearchParams({
		method: 'user.gettopartists',
		user: inputs.lastfmUser,
		period: '7day',
		limit: '5',
		api_key: inputs.lastfmApiKey,
		format: 'json',
	});
	const data = await call(fetch, `https://ws.audioscrobbler.com/2.0/?${query}`);
	const artists: Artist[] = data.topartists.artist;
	if (!artists.length) {
		console.log('No scrobbles in the last 7 days, nothing to post.');
		return { ok: true };
	}
	const { text, facets } = buildPost(artists);
	console.log(text);
	if (inputs.dryRun) return { ok: true, text };

	const mastodon = async () => {
		const instance = inputs.mastodonInstance!.replace(/\/+$/, '');
		await call(fetch, `${instance}/api/v1/statuses`, post({ status: text }, inputs.mastodonToken));
	};
	const bluesky = async () => {
		const session = await call(
			fetch,
			`${BSKY}/com.atproto.server.createSession`,
			post({ identifier: inputs.blueskyHandle, password: inputs.blueskyAppPassword }),
		);
		const record = { $type: 'app.bsky.feed.post', text, facets, createdAt: new Date().toISOString() };
		await call(
			fetch,
			`${BSKY}/com.atproto.repo.createRecord`,
			post({ repo: session.did, collection: 'app.bsky.feed.post', record }, session.accessJwt),
		);
	};

	const platforms = [
		inputs.mastodonInstance && inputs.mastodonToken && mastodon(),
		inputs.blueskyHandle && inputs.blueskyAppPassword && bluesky(),
	].filter((p) => p instanceof Promise);
	if (!platforms.length) {
		console.log('::error::No platform configured: set the Mastodon and/or Bluesky inputs.');
		return { ok: false, text };
	}
	const results = await Promise.allSettled(platforms);
	for (const r of results) if (r.status === 'rejected') console.log(`::error::${r.reason.message}`);
	return { ok: results.every((r) => r.status === 'fulfilled'), text };
}

if (import.meta.main) {
	// The runner passes inputs as INPUT_<NAME> env vars and does not enforce `required`.
	const input = (name: string) => process.env[`INPUT_${name.toUpperCase()}`]?.trim() || undefined;
	const required = (name: string) => {
		const value = input(name);
		if (!value) throw new Error(`Input required and not supplied: ${name}`);
		return value;
	};
	const { ok, text } = await Promise.resolve()
		.then(() =>
			run({
				lastfmApiKey: required('lastfm-api-key'),
				lastfmUser: required('lastfm-user'),
				mastodonInstance: input('mastodon-instance'),
				mastodonToken: input('mastodon-token'),
				blueskyHandle: input('bluesky-handle'),
				blueskyAppPassword: input('bluesky-app-password'),
				dryRun: input('dry-run') === 'true',
			}),
		)
		.catch((error: Error) => {
			console.log(`::error::${error.message}`);
			return { ok: false, text: undefined };
		});
	if (text && process.env.GITHUB_OUTPUT) {
		// Heredoc form with a random delimiter, so the text can never end the value early.
		const eof = `EOF_${randomUUID()}`;
		appendFileSync(process.env.GITHUB_OUTPUT, `text<<${eof}\n${text}\n${eof}\n`);
	}
	process.exitCode = ok ? 0 : 1;
}
