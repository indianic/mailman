import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildIndex } from '../src/sessions/index.js';
import { extractSkeleton, redact, renderDigest } from '../src/sessions/skeleton.js';
import { listSessionsTool } from '../src/tools/list-sessions.js';
import { readSessionDigestTool } from '../src/tools/read-session-digest.js';

/**
 * T-010 (T-008 finding #2): the session-report redaction corpus.
 *
 * Every value is fake. Token prefixes that secret scanners know are joined at
 * runtime so no literal token-shaped string sits in this file.
 */
const j = (...parts: string[]): string => parts.join('');

const GOOGLE_CLIENT_SECRET = j('GOCSPX', '-', 'FakeClientSecret0123456789ab');
const GOOGLE_ACCESS_TOKEN = j('ya29', '.', 'FakeAccessToken_0123456789abcdefghij');
const GOOGLE_REFRESH_TOKEN = j('1', '//', '0gFakeRefreshToken-0123456789abcdef');
const GITHUB_PAT = j('ghp', '_', 'FakeFakeFakeFakeFakeFakeFake0123');

/** [label, input, the secret that must not survive]. */
const LEAKS: Array<[string, string, string]> = [
  ['env DB_PASSWORD=', 'DB_PASSWORD=Fake-db-pw-1234 npm run migrate', 'Fake-db-pw-1234'],
  ['env GITHUB_TOKEN=', 'export GITHUB_TOKEN=faketoken1234abcd', 'faketoken1234abcd'],
  ['env AWS_SECRET_ACCESS_KEY=', 'AWS_SECRET_ACCESS_KEY=fakeAwsSecret/Key+1234567890abcdEFGH', 'fakeAwsSecret/Key+1234567890abcdEFGH'],
  ['env MAILMAN_PASS=', 'MAILMAN_PASS=fakepass99 mailman send', 'fakepass99'],
  ['short env value', 'DB_PASS=fk12x', 'fk12x'],
  ['lowercase db_password=', 'set db_password=fakepw12 in .env', 'fakepw12'],
  ['quoted env passphrase', 'export MCP_MAILMAN_PASSPHRASE="fake open sesame phrase"', 'open sesame phrase'],
  ['quoted passphrase key', 'passphrase: "fake correct horse battery"', 'correct horse battery'],
  ['single-quoted password', "password = 'fake pass with spaces'", 'pass with spaces'],
  ['json client_secret', '{"client_secret": "fake-client-secret-123"}', 'fake-client-secret-123'],
  ['Authorization: Basic', 'Authorization: Basic ZmFrZXVzZXI6ZmFrZXBhc3M=', 'ZmFrZXVzZXI6ZmFrZXBhc3M'],
  ['curl Basic header', 'curl -H "Authorization: Basic ZmFrZTpmYWtl" https://api.example.test', 'ZmFrZTpmYWtl'],
  ['postgres URL userinfo', 'psql postgres://fakeuser:fakepw123@db.example.test:5432/app', 'fakepw123'],
  ['https URL userinfo', 'git clone https://x-access-token:fakeghtoken123@github.com/org/repo.git', 'fakeghtoken123'],
  ['Google client secret', `client secret is ${GOOGLE_CLIENT_SECRET}`, GOOGLE_CLIENT_SECRET],
  ['Google access token', `access ${GOOGLE_ACCESS_TOKEN} expired`, GOOGLE_ACCESS_TOKEN],
  ['Google refresh token', `refresh ${GOOGLE_REFRESH_TOKEN}`, GOOGLE_REFRESH_TOKEN],
  ['4x4 app password', 'my app password is abcd efgh ijkl mnop', 'abcd efgh ijkl mnop'],
  ['4x4 after password:', 'Gmail password: qrst uvwx yzab cdef', 'qrst uvwx yzab cdef'],
  ['email address', 'mail it to alice.fake@example.com please', 'alice.fake@example.com'],
  [
    'unterminated private key',
    '-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAAFAKEFAKEFAKE\nFAKESECONDLINE',
    'b3BlbnNzaC1rZXktdjEAAAAAFAKEFAKEFAKE',
  ],
];

/** Ordinary prose that must come through untouched. */
const PROSE = [
  'the password field is required',
  'token count went from 1200 to 900',
  'Basic authentication is disabled',
  'fix the release script token handling',
  'tests pass: 467/468',
  'that will make this work',
  'clone git@github.com:acme/repo.git',
  'npx @integratex/mailman@1.8.0',
  'open http://localhost:3000/path',
  'set TOKEN_TTL in the config',
  'add icon@2x.png to the header',
  'Basic auth with base64 please',
];

for (const [label, input, secret] of LEAKS) {
  test(`redact: ${label}`, () => {
    const out = redact(input);
    assert.ok(!out.includes(secret), `leaked: ${out}`);
    assert.match(out, /\[redacted/);
  });
}

test('redact leaves ordinary prose alone', () => {
  for (const line of PROSE) assert.equal(redact(line), line);
});

// redact() now sees whole prompts, not the 600-char cut, so a rule that
// backtracks quadratically would hang list_sessions on one pasted log.
test('redact stays fast on long hostile input', () => {
  const hostile = {
    'ey- run': 'ey-'.repeat(20000),
    'dash segments': 'ab-'.repeat(20000),
    'dotted run': `${'a.'.repeat(30000)}@`,
    'upper name': 'KEY_'.repeat(15000),
    'password + spaces': `password${' '.repeat(60000)}`,
    'BEGIN without END': '-----BEGIN RSA PRIVATE KEY----- x '.repeat(2000),
  };
  for (const [label, input] of Object.entries(hostile)) {
    const started = performance.now();
    redact(input);
    const ms = performance.now() - started;
    assert.ok(ms < 1000, `${label}: ${ms.toFixed(0)} ms`);
  }
});

function makeFixture(): { root: string; config: string; cleanup: () => void } {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mailman-redaction-'));
  const root = path.join(base, 'projects');
  const config = path.join(base, 'config');
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(config, { recursive: true });
  process.env.MAILMAN_SESSIONS_DIR = root;
  process.env.MCP_MAILMAN_CONFIG_DIR = config;
  return { root, config, cleanup: () => fs.rmSync(base, { recursive: true, force: true }) };
}

function writeSession(root: string, id: string, records: unknown[]): void {
  const dir = path.join(root, '-Users-dev-Sites-leaky');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${id}.jsonl`), records.map((r) => JSON.stringify(r)).join('\n'), 'utf8');
}

const KEY_BODY = 'FAKEKEYBODYLINEFAKEKEYBODYLINE';
const AI_TITLE_SECRET = 'Fake-db-pw-1234';
const PROMPT_SECRET = 'fakepromptpw99';
const EMAIL = 'alice.fake@example.com';

function leakySession(withTitle: boolean): unknown[] {
  return [
    {
      type: 'user',
      isSidechain: false,
      cwd: '/Users/dev/Sites/leaky',
      gitBranch: `leak/${GITHUB_PAT}`,
      timestamp: '2026-09-20T10:00:01.000Z',
      message: {
        role: 'user',
        // The key starts inside the 600-char prompt cap and ends past it.
        content: `MAILMAN_PASS=${PROMPT_SECRET} ${'x'.repeat(500)} -----BEGIN RSA PRIVATE KEY-----\n${KEY_BODY}\n${'A'.repeat(200)}\n-----END RSA PRIVATE KEY-----`,
      },
    },
    {
      type: 'assistant',
      isSidechain: false,
      timestamp: '2026-09-20T10:00:05.000Z',
      message: {
        role: 'assistant',
        content: [
          { type: 'text', text: `Sending to ${EMAIL}.` },
          // The token straddles the 120-char tool target cap.
          { type: 'tool_use', name: 'Bash', input: { command: `echo ${'y'.repeat(100)} ${GITHUB_PAT}` } },
        ],
      },
    },
    ...(withTitle
      ? [{ type: 'ai-title', aiTitle: `Rotate DB_PASSWORD=${AI_TITLE_SECRET} for ${EMAIL}`, sessionId: 'leak0001' }]
      : []),
  ];
}

const SECRETS = [AI_TITLE_SECRET, PROMPT_SECRET, EMAIL, KEY_BODY, GITHUB_PAT, GITHUB_PAT.slice(0, 12)];

function assertClean(label: string, text: string): void {
  for (const s of SECRETS) assert.ok(!text.includes(s), `${label} leaked ${s.slice(0, 4)}…: ${text.slice(0, 300)}`);
}

async function withLeakyIndex(fn: (index: Awaited<ReturnType<typeof buildIndex>>) => Promise<void>): Promise<void> {
  const { root, cleanup } = makeFixture();
  try {
    writeSession(root, 'leak0001-0000-0000-0000-000000000001', leakySession(true));
    writeSession(root, 'leak0002-0000-0000-0000-000000000002', leakySession(false));
    const index = await buildIndex({ refresh: true });
    assert.equal(index.sessions.length, 2);
    await fn(index);
  } finally {
    cleanup();
  }
}

test('skeleton: a private key cut by the prompt cap is redacted', () =>
  withLeakyIndex(async (index) => {
    for (const meta of index.sessions) {
      const sk = await extractSkeleton(meta);
      const prompt = sk.turns.find((t) => t.role === 'user');
      assert.ok(prompt);
      assert.ok(!prompt.text.includes(KEY_BODY), `key body leaked: …${prompt.text.slice(-120)}`);
    }
  }));

test('skeleton: a token cut by the tool target cap is redacted', () =>
  withLeakyIndex(async (index) => {
    for (const meta of index.sessions) {
      const sk = await extractSkeleton(meta);
      const tools = JSON.stringify(sk.turns.flatMap((t) => t.tools ?? []));
      assert.ok(!tools.includes(GITHUB_PAT.slice(0, 12)), `token prefix leaked: ${tools.slice(-80)}`);
    }
  }));

test('index: the title is scrubbed (host title and first-prompt fallback)', () =>
  withLeakyIndex(async (index) => {
    for (const meta of index.sessions) assertClean('title', meta.title);
  }));

test('index: the git branch is scrubbed', () =>
  withLeakyIndex(async (index) => {
    for (const meta of index.sessions) assertClean('branch', meta.gitBranch);
  }));

test('tools: list_sessions, read_session_digest and the digest carry no secret', () =>
  withLeakyIndex(async (index) => {
    for (const meta of index.sessions) {
      const sk = await extractSkeleton(meta);
      assertClean('skeleton', JSON.stringify(sk.turns));
      assertClean('digest', renderDigest([sk]));
    }
    const listed = await listSessionsTool.handler({});
    assertClean('list_sessions', listed.content[0].text);
    const digest = await readSessionDigestTool.handler({ sessionIds: ['leak0001', 'leak0002'] });
    assertClean('read_session_digest', digest.content[0].text);
  }));

test('an index cache written before the fix is not served', async () => {
  const { root, config, cleanup } = makeFixture();
  try {
    writeSession(root, 'leak0001-0000-0000-0000-000000000001', leakySession(true));
    await buildIndex({ refresh: true });

    // What a pre-fix build left on disk: version 1, raw title.
    const cachePath = path.join(config, 'session-index.json');
    const cache = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    cache.version = 1;
    for (const entry of Object.values(cache.entries) as Array<{ meta: { title: string } }>) {
      entry.meta.title = `Rotate DB_PASSWORD=${AI_TITLE_SECRET}`;
    }
    fs.writeFileSync(cachePath, JSON.stringify(cache), 'utf8');

    const index = await buildIndex();
    for (const meta of index.sessions) assertClean('cached title', meta.title);
  } finally {
    cleanup();
  }
});
