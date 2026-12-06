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
const LASTFM = 'https://ws.audioscrobbler.com/2.0/';
const PRO_REQUIRED = 33;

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

export type Result = { ok: boolean; text?: string; mastodonLink?: string; blueskyLink?: string };

/** Posts the weekly top artists; `ok` is false if any configured platform failed, `text` is the post, the URLs link to it. */
export async function run(inputs: Inputs, fetch = globalThis.fetch): Promise<Result> {
	const query = new URLSearchParams({
		method: 'user.gettopartists',
		user: inputs.lastfmUser,
		period: '7day',
		limit: '5',
		api_key: inputs.lastfmApiKey,
		format: 'json',
	});
	const res = await fetch(`${LASTFM}?${query}`);
	const data = await res.json().catch(() => ({}));
	// Permanent until the key owner subscribes, so say what to do instead of dumping the 403
	if (data.error === PRO_REQUIRED)
		throw new Error(
			'Last.fm error 33 (Pro Required): since 1 December 2026, the account that owns the API key needs an active Last.fm Pro subscription. See https://support.last.fm/t/api-keys-will-require-pro-from-1st-december/121030',
		);
	if (!res.ok || data.error) throw new Error(`GET ${LASTFM}: ${res.status} ${data.message ?? res.statusText}`);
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
		const status = await call(fetch, `${instance}/api/v1/statuses`, post({ status: text }, inputs.mastodonToken));
		return status.url as string;
	};
	const bluesky = async () => {
		const session = await call(
			fetch,
			`${BSKY}/com.atproto.server.createSession`,
			post({ identifier: inputs.blueskyHandle, password: inputs.blueskyAppPassword }),
		);
		const record = { $type: 'app.bsky.feed.post', text, facets, createdAt: new Date().toISOString() };
		const { uri } = await call(
			fetch,
			`${BSKY}/com.atproto.repo.createRecord`,
			post({ repo: session.did, collection: 'app.bsky.feed.post', record }, session.accessJwt),
		);
		// at://<did>/app.bsky.feed.post/<rkey>
		const [, , did, , rkey] = (uri as string).split('/');
		return `https://bsky.app/profile/${did}/post/${rkey}`;
	};

	// Kept in this order (skipped platforms included) so the results line up with the URLs below.
	const platforms = [
		inputs.mastodonInstance && inputs.mastodonToken && mastodon(),
		inputs.blueskyHandle && inputs.blueskyAppPassword && bluesky(),
	];
	if (!platforms.some((p) => p instanceof Promise)) {
		console.log('::error::No platform configured: set the Mastodon and/or Bluesky inputs.');
		return { ok: false, text };
	}
	const results = await Promise.allSettled(platforms);
	for (const r of results) if (r.status === 'rejected') console.log(`::error::${r.reason.message}`);
	const [mastodonLink, blueskyLink] = results.map((r) => (r.status === 'fulfilled' && r.value) || undefined);
	return { ok: results.every((r) => r.status === 'fulfilled'), text, mastodonLink, blueskyLink };
}

if (import.meta.main) {
	// The runner passes inputs as INPUT_<NAME> env vars and does not enforce `required`.
	const input = (name: string) => process.env[`INPUT_${name.toUpperCase()}`]?.trim() || undefined;
	const required = (name: string) => {
		const value = input(name);
		if (!value) throw new Error(`Input required and not supplied: ${name}`);
		return value;
	};
	const { ok, text, mastodonLink, blueskyLink } = await Promise.resolve()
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
		.catch((error: Error): Result => {
			console.log(`::error::${error.message}`);
			return { ok: false };
		});
	const outputs = { message: text, mastodon_link: mastodonLink, bluesky_link: blueskyLink };
	for (const [name, value] of Object.entries(outputs)) {
		if (!value || !process.env.GITHUB_OUTPUT) continue;
		// Heredoc form with a random delimiter, so the value can never end early.
		const eof = `EOF_${randomUUID()}`;
		appendFileSync(process.env.GITHUB_OUTPUT, `${name}<<${eof}\n${value}\n${eof}\n`);
	}
	process.exitCode = ok ? 0 : 1;
}
