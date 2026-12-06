import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPost, run, type Inputs } from './index.ts';

type Call = { url: string; init?: RequestInit };

// Answers each request with the first route whose URL prefix matches; a route can be a status code to fail it, or a Response.
function fakeFetch(routes: Record<string, unknown>) {
	const calls: Call[] = [];
	const fetch = async (url: string | URL | Request, init?: RequestInit) => {
		calls.push({ url: String(url), init });
		const [, body] = Object.entries(routes).find(([prefix]) => String(url).startsWith(prefix)) ?? [, 404];
		if (body instanceof Response) return body;
		return typeof body === 'number'
			? new Response('nope', { status: body })
			: Response.json(body);
	};
	return { fetch: fetch as typeof globalThis.fetch, calls };
}

const LASTFM = 'https://ws.audioscrobbler.com/2.0/';
const MASTODON = 'https://mastodon.example/api/v1/statuses';
const BSKY_SESSION = 'https://bsky.social/xrpc/com.atproto.server.createSession';
const BSKY_RECORD = 'https://bsky.social/xrpc/com.atproto.repo.createRecord';

const inputs: Inputs = {
	lastfmApiKey: 'key',
	lastfmUser: 'jan',
	blueskyHandle: 'jan.bsky.social',
	blueskyAppPassword: 'app-pw',
	mastodonInstance: 'https://mastodon.example/',
	mastodonToken: 'masto-token',
};

const artists = [
	{ name: 'Oneohtrix Point Never', playcount: '51' },
	{ name: 'Clark', playcount: '42' },
	{ name: 'Caterina Barbieri', playcount: '33' },
	{ name: 'Broadcast', playcount: '27' },
	{ name: 'James Holden', playcount: '22' },
];

test('buildPost formats the top artists and tags #lastfm by UTF-8 byte offset', () => {
	assert.deepEqual(buildPost(artists), {
		text: '♫ My Top 5 #lastfm artists: Oneohtrix Point Never (51), Clark (42), Caterina Barbieri (33), Broadcast (27), James Holden (22)',
		facets: [
			{
				index: { byteStart: 13, byteEnd: 20 },
				features: [{ $type: 'app.bsky.richtext.facet#tag', tag: 'lastfm' }],
			},
		],
	});
});

const routes = () => ({
	[LASTFM]: { topartists: { artist: [{ name: 'Oneohtrix Point Never', playcount: '51' }, { name: 'Clark', playcount: '42' }] } },
	[MASTODON]: { id: '1', url: 'https://mastodon.example/@jan/1' },
	[BSKY_SESSION]: { accessJwt: 'jwt', did: 'did:plc:jan' },
	[BSKY_RECORD]: { uri: 'at://did:plc:jan/app.bsky.feed.post/3abc' },
});

test('run posts the weekly top artists to Mastodon and Bluesky', async () => {
	const { fetch, calls } = fakeFetch(routes());

	const text = '♫ My Top 2 #lastfm artists: Oneohtrix Point Never (51), Clark (42)';
	assert.deepEqual(await run(inputs, fetch), {
		ok: true,
		text,
		mastodonLink: 'https://mastodon.example/@jan/1',
		blueskyLink: 'https://bsky.app/profile/did:plc:jan/post/3abc',
	});

	const lastfm = new URL(calls[0].url);
	assert.equal(lastfm.searchParams.get('method'), 'user.gettopartists');
	assert.equal(lastfm.searchParams.get('period'), '7day');
	assert.equal(lastfm.searchParams.get('user'), 'jan');

	const mastodon = calls.find((c) => c.url === MASTODON)!;
	assert.equal(new Headers(mastodon.init?.headers).get('authorization'), 'Bearer masto-token');
	assert.equal(JSON.parse(String(mastodon.init?.body)).status, text);

	const session = calls.find((c) => c.url === BSKY_SESSION)!;
	assert.deepEqual(JSON.parse(String(session.init?.body)), { identifier: 'jan.bsky.social', password: 'app-pw' });

	const record = calls.find((c) => c.url === BSKY_RECORD)!;
	assert.equal(new Headers(record.init?.headers).get('authorization'), 'Bearer jwt');
	const body = JSON.parse(String(record.init?.body));
	assert.equal(body.repo, 'did:plc:jan');
	assert.equal(body.collection, 'app.bsky.feed.post');
	assert.equal(body.record.$type, 'app.bsky.feed.post');
	assert.equal(body.record.text, text);
	assert.equal(body.record.facets[0].index.byteStart, 13);
});

test('run still posts to Bluesky when Mastodon fails, and reports the failure', async () => {
	const { fetch, calls } = fakeFetch({ ...routes(), [MASTODON]: 500 });

	const result = await run(inputs, fetch);
	assert.equal(result.ok, false);
	assert.equal(result.mastodonLink, undefined);
	assert.equal(result.blueskyLink, 'https://bsky.app/profile/did:plc:jan/post/3abc');
	assert.ok(calls.some((c) => c.url === BSKY_RECORD));
});

test('run skips a platform whose credentials are not set', async () => {
	const { fetch, calls } = fakeFetch(routes());
	const { mastodonToken, ...blueskyOnly } = inputs;

	assert.equal((await run(blueskyOnly, fetch)).ok, true);
	assert.ok(!calls.some((c) => c.url === MASTODON));
	assert.ok(calls.some((c) => c.url === BSKY_RECORD));
});

test('run with dryRun fetches Last.fm but posts nowhere', async () => {
	const { fetch, calls } = fakeFetch(routes());

	assert.equal((await run({ ...inputs, dryRun: true }, fetch)).ok, true);
	assert.deepEqual(calls.map((c) => new URL(c.url).origin), ['https://ws.audioscrobbler.com']);
});

test('run posts nothing for a week without scrobbles', async () => {
	const { fetch, calls } = fakeFetch({ ...routes(), [LASTFM]: { topartists: { artist: [] } } });

	assert.equal((await run(inputs, fetch)).ok, true);
	assert.equal(calls.length, 1);
});

test('run explains Last.fm error 33 and posts nowhere', async () => {
	const pro = { error: 33, message: 'Pro Required - The owner of this API key must have an active Pro subscription' };
	const { fetch, calls } = fakeFetch({ ...routes(), [LASTFM]: Response.json(pro, { status: 403 }) });

	await assert.rejects(run(inputs, fetch), /needs an active Last\.fm Pro subscription/);
	assert.equal(calls.length, 1);
});

test('run fails when no platform is configured', async () => {
	const { fetch } = fakeFetch(routes());

	assert.equal((await run({ lastfmApiKey: 'key', lastfmUser: 'jan' }, fetch)).ok, false);
});
