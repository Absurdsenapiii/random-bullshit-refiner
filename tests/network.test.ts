// Job-listing URL ingestion: SSRF defences, redirects, DNS rebinding,
// robots.txt, size limits and job-posting extraction.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { checkUrlShape, resolveSafely, isPublicAddress, UnsafeUrlError, strictPolicy } from '../server/src/security/netguard.ts';
import type { NetPolicy } from '../server/src/security/netguard.ts';
import { fetchJobListing, robotsAllows, FetchFailed } from '../server/src/ingest/jobfetch.ts';
import { extractListing } from '../server/src/ingest/html.ts';

const isCode = (code: string) => (e: unknown) => (e instanceof UnsafeUrlError || e instanceof FetchFailed) && e.code === code;

test('private, loopback, link-local and reserved addresses are not public', () => {
  for (const a of ['127.0.0.1', '10.1.2.3', '172.16.5.5', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', '::', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:a9fe:a9fe', '::ffff:10.0.0.1', '::127.0.0.1', '64:ff9b::a00:1', '2002:7f00:1::', '224.0.0.1', '2001:db8::1']) {
    assert.equal(isPublicAddress(a), false, a);
  }
  for (const a of ['93.184.215.14', '8.8.8.8', '2606:4700:4700::1111', '::ffff:8.8.8.8']) assert.equal(isPublicAddress(a), true, a);
});

test('unsafe URLs are rejected before any network access', () => {
  const cases: [string, string][] = [
    ['file:///etc/passwd', 'unsupported_scheme'],
    ['ftp://example.com/job', 'unsupported_scheme'],
    ['javascript:alert(1)', 'unsupported_scheme'],
    ['http://user:pass@example.com/job', 'credentials_in_url'],
    ['http://example.com:22/', 'port_not_allowed'],
    ['http://localhost/', 'private_host'],
    ['http://intranet/', 'private_host'],
    ['http://printer.local/', 'private_host'],
    ['http://127.0.0.1/', 'private_address'],
    ['http://2130706433/', 'private_address'], // decimal form of 127.0.0.1
    ['http://0x7f000001/', 'private_address'], // hex form
    ['http://0177.0.0.1/', 'private_address'], // octal form
    ['http://[::1]/', 'private_address'],
    ['http://[::ffff:169.254.169.254]/', 'private_address'],
    ['http://169.254.169.254/latest/meta-data/', 'private_address'],
    ['not a url', 'invalid_url'],
  ];
  for (const [url, code] of cases) assert.throws(() => checkUrlShape(url), isCode(code), url);
  assert.equal(checkUrlShape('https://jobs.example.com/123').hostname, 'jobs.example.com');
});

test('DNS answers pointing inside the network are refused (including mixed answers)', async () => {
  const policy = (answers: string[]): NetPolicy => ({ ...strictPolicy, resolve: async () => answers.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })) });
  await assert.rejects(resolveSafely('evil.example', policy(['10.0.0.8'])), isCode('private_address'));
  await assert.rejects(resolveSafely('evil.example', policy(['93.184.215.14', '127.0.0.1'])), isCode('private_address'));
  assert.equal((await resolveSafely('ok.example', policy(['93.184.215.14']))).address, '93.184.215.14');
});

test('robots.txt rules are honoured', () => {
  const robots = 'User-agent: *\nDisallow: /private\nAllow: /private/jobs\n\nUser-agent: BadBot\nDisallow: /';
  assert.equal(robotsAllows(robots, '/jobs/1'), true);
  assert.equal(robotsAllows(robots, '/private/x'), false);
  assert.equal(robotsAllows(robots, '/private/jobs/2'), true);
  assert.equal(robotsAllows('User-agent: RandomBullshitRefiner\nDisallow: /', '/anything'), false);
  assert.equal(robotsAllows('User-agent: *\nDisallow:', '/anything'), true);
  assert.equal(robotsAllows('User-agent: *\nDisallow: /*.php$', '/a.php'), false);
  assert.equal(robotsAllows('User-agent: *\nDisallow: /*.php$', '/a.php?x=1'), true);
});

test('job postings are extracted from JSON-LD, and scripts never leak into text', () => {
  const html = `<html><head><title>Job</title><script>var secret = "do not include";</script>
    <script type="application/ld+json">{"@context":"https://schema.org","@type":"JobPosting","title":"Logistics Coordinator","hiringOrganization":{"@type":"Organization","name":"Meridian Freight"},"description":"<p>Coordinate <b>shipments</b>.</p><ul><li>Excel</li></ul>","employmentType":"FULL_TIME"}</script></head>
    <body><nav>menu</nav><main><h1>Logistics Coordinator</h1></main></body></html>`;
  const l = extractListing(html, 'text/html');
  assert.equal(l.method, 'jsonld');
  assert.equal(l.title, 'Logistics Coordinator');
  assert.equal(l.company, 'Meridian Freight');
  assert.match(l.text, /Coordinate shipments/);
  assert.match(l.text, /- Excel/);
  assert.ok(!l.text.includes('do not include'));
  const plain = extractListing('<body><style>.x{}</style><main><p>We need a forklift driver. '.padEnd(600, 'x') + '</p><script>alert(1)</script></main></body>', 'text/html');
  assert.equal(plain.method, 'html');
  assert.ok(!plain.text.includes('alert(1)'));
  assert.ok(!plain.text.includes('.x{}'));
});

// ---------------------------------------------------------------- live fetches against a local test server

let server: http.Server;
let port = 0;
const hits: string[] = [];

before(async () => {
  server = http.createServer((req, res) => {
    hits.push(req.url ?? '');
    const ua = String(req.headers['user-agent'] ?? '');
    if (req.url === '/robots.txt') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('User-agent: *\nDisallow: /blocked\n');
      return;
    }
    if (req.url === '/job') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<html><body><main><h1>Junior Analyst</h1><p>${'We need someone who knows Excel and SQL. '.repeat(20)}</p><p>UA:${ua.startsWith('RandomBullshitRefiner') ? 'ok' : 'bad'}</p></main></body></html>`);
      return;
    }
    if (req.url === '/redirect-internal') {
      res.writeHead(302, { location: 'http://internal.example.com/admin' });
      res.end();
      return;
    }
    if (req.url === '/redirect-loopback') {
      res.writeHead(302, { location: 'http://127.0.0.1:9/' });
      res.end();
      return;
    }
    if (req.url === '/huge') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<p>' + 'x'.repeat(4 * 1024 * 1024) + '</p>');
      return;
    }
    if (req.url === '/login') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<form><input type="password" name="p"></form><p>Sign in to view this job</p>');
      return;
    }
    if (req.url === '/drip') {
      // Sends one byte at a time, slowly enough that an idle-socket timeout never fires.
      res.writeHead(200, { 'content-type': 'text/html' });
      const t = setInterval(() => res.write('x'), 200);
      res.on('close', () => clearInterval(t));
      return;
    }
    if (req.url === '/forbidden') {
      res.writeHead(403, { 'content-type': 'text/html' });
      res.end('no');
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  port = (server.address() as AddressInfo).port;
});

after(() => new Promise<void>((r) => server.close(() => r())));

// Test policy: "jobs.example.com" resolves to the local test server; "internal.example.com" to a private address.
function testPolicy(): NetPolicy {
  return {
    allowedPorts: [80, 443, port],
    isAddressAllowed: (a) => a === '127.0.0.1' || isPublicAddress(a),
    resolve: async (h) => {
      if (h === 'jobs.example.com') return [{ address: '127.0.0.1', family: 4 }];
      if (h === 'internal.example.com') return [{ address: '10.0.0.5', family: 4 }];
      throw new Error('NXDOMAIN');
    },
  };
}

test('a public listing is fetched with an honest user agent', async () => {
  const l = await fetchJobListing(`http://jobs.example.com:${port}/job`, testPolicy());
  assert.equal(l.method, 'html');
  assert.match(l.text, /Excel and SQL/);
  assert.match(l.text, /UA:ok/);
});

test('redirects into the private network are refused at every hop', async () => {
  const before = hits.length;
  await assert.rejects(fetchJobListing(`http://jobs.example.com:${port}/redirect-internal`, testPolicy()), isCode('private_address'));
  await assert.rejects(fetchJobListing(`http://jobs.example.com:${port}/redirect-loopback`, { ...testPolicy(), isAddressAllowed: isPublicAddress, resolve: testPolicy().resolve }), isCode('private_address'));
  assert.ok(hits.slice(before).every((h) => h !== '/admin'));
});

test('a slow-drip server is cut off by the overall deadline', async () => {
  const t0 = Date.now();
  await assert.rejects(fetchJobListing(`http://jobs.example.com:${port}/drip`, testPolicy(), { totalTimeoutMs: 1500 }), isCode('timeout'));
  assert.ok(Date.now() - t0 < 4000, 'gave up close to the deadline');
});

test('robots.txt disallow, login walls, 403s and oversized pages fail with clear codes', async () => {
  await assert.rejects(fetchJobListing(`http://jobs.example.com:${port}/blocked`, testPolicy()), isCode('robots_disallowed'));
  await assert.rejects(fetchJobListing(`http://jobs.example.com:${port}/login`, testPolicy()), isCode('login_required'));
  await assert.rejects(fetchJobListing(`http://jobs.example.com:${port}/forbidden`, testPolicy()), isCode('access_denied'));
  await assert.rejects(fetchJobListing(`http://jobs.example.com:${port}/huge`, testPolicy()), isCode('too_large'));
});
