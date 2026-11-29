// Fetch a publicly accessible job listing on the user's request.
// - SSRF-safe (see netguard.ts); every redirect hop is re-validated
// - honours robots.txt for RBR's user agent; never logs in, never solves
//   challenges, never retries around a block
// - hard limits on time, size and decompressed size

import http from 'node:http';
import https from 'node:https';
import zlib from 'node:zlib';
import type { IncomingHttpHeaders } from 'node:http';
import { checkUrlShape, resolveSafely, pinnedLookup, strictPolicy, UnsafeUrlError } from '../security/netguard.ts';
import type { NetPolicy } from '../security/netguard.ts';
import { extractListingIsolated } from './sandbox.ts';
import { APP_VERSION } from '../config.ts';
import type { FetchedListing } from '../../../shared/types.ts';

export const USER_AGENT_TOKEN = 'RandomBullshitRefiner';
export const USER_AGENT = `${USER_AGENT_TOKEN}/${APP_VERSION} (self-hosted; fetches one page when its user asks)`;

export class FetchFailed extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

interface RawResponse {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

interface FetchOpts {
  policy: NetPolicy;
  maxBytes: number;
  /** Idle-socket timeout for one request. */
  timeoutMs: number;
  /** Absolute time (ms since epoch) by which the whole fetch, including redirects, must finish. */
  deadline: number;
  accept: string;
}

const TOO_SLOW = 'The website took too long to send the page. Paste the job description instead.';

function requestOnce(url: URL, opts: FetchOpts, address: { address: string; family: number }): Promise<RawResponse> {
  const isHttps = url.protocol === 'https:';
  const mod = isHttps ? https : http;
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  const remaining = opts.deadline - Date.now();
  if (remaining <= 0) return Promise.reject(new FetchFailed('timeout', TOO_SLOW));
  return new Promise((outerResolve, outerReject) => {
    // A hard wall-clock limit: a server that drips one byte at a time never trips the idle timeout.
    const killer = setTimeout(() => req.destroy(new FetchFailed('timeout', TOO_SLOW)), remaining);
    const resolve = (v: RawResponse) => {
      clearTimeout(killer);
      outerResolve(v);
    };
    const reject = (e: unknown) => {
      clearTimeout(killer);
      outerReject(e);
    };
    const req = mod.request(
      {
        protocol: url.protocol,
        hostname,
        port: url.port || (isHttps ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method: 'GET',
        agent: false,
        lookup: pinnedLookup(address) as never,
        timeout: opts.timeoutMs,
        headers: {
          'User-Agent': USER_AGENT,
          Accept: opts.accept,
          'Accept-Encoding': 'gzip, deflate, br',
          'Accept-Language': 'en;q=1, *;q=0.5',
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          res.resume();
          resolve({ status, headers: res.headers, body: Buffer.alloc(0) });
          return;
        }
        const declared = Number(res.headers['content-length'] ?? 0);
        if (declared && declared > opts.maxBytes) {
          res.destroy();
          reject(new FetchFailed('too_large', 'That page is too large to import. Paste the job description instead.'));
          return;
        }
        const enc = String(res.headers['content-encoding'] ?? '').toLowerCase();
        let stream: NodeJS.ReadableStream = res;
        const limit = { maxOutputLength: opts.maxBytes };
        if (enc === 'gzip' || enc === 'x-gzip') stream = res.pipe(zlib.createGunzip(limit));
        else if (enc === 'deflate') stream = res.pipe(zlib.createInflate(limit));
        else if (enc === 'br') stream = res.pipe(zlib.createBrotliDecompress(limit));
        const chunks: Buffer[] = [];
        let total = 0;
        stream.on('data', (c: Buffer) => {
          total += c.length;
          if (total > opts.maxBytes) {
            res.destroy();
            reject(new FetchFailed('too_large', 'That page is too large to import. Paste the job description instead.'));
            return;
          }
          chunks.push(c);
        });
        stream.on('end', () => resolve({ status, headers: res.headers, body: Buffer.concat(chunks) }));
        stream.on('error', () => reject(new FetchFailed('bad_response', 'The website sent a response RBR could not read.')));
        res.on('error', (e) => reject(e instanceof FetchFailed ? e : new FetchFailed('bad_response', 'The website sent a response RBR could not read.')));
      },
    );
    req.on('timeout', () => req.destroy(new FetchFailed('timeout', 'The website took too long to respond.')));
    req.on('error', (e) => reject(e instanceof FetchFailed ? e : new FetchFailed('network', 'Could not connect to that website.')));
    req.end();
  });
}

/** GET with manual, re-validated redirects. */
export async function safeGet(rawUrl: string, opts: Partial<FetchOpts> = {}): Promise<{ url: URL; res: RawResponse }> {
  const o: FetchOpts = {
    policy: opts.policy ?? strictPolicy,
    maxBytes: opts.maxBytes ?? 3 * 1024 * 1024,
    timeoutMs: opts.timeoutMs ?? 15_000,
    deadline: opts.deadline ?? Date.now() + 25_000,
    accept: opts.accept ?? 'text/html,application/xhtml+xml,text/plain;q=0.8',
  };
  let url = checkUrlShape(rawUrl, o.policy);
  for (let hop = 0; hop <= 4; hop++) {
    const address = await resolveSafely(url.hostname, o.policy);
    const res = await requestOnce(url, o, address);
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.location;
      if (!loc) throw new FetchFailed('bad_redirect', 'The website redirected without saying where to.');
      if (hop === 4) throw new FetchFailed('too_many_redirects', 'The website redirected too many times.');
      url = checkUrlShape(new URL(String(loc), url).toString(), o.policy);
      continue;
    }
    return { url, res };
  }
  throw new FetchFailed('too_many_redirects', 'The website redirected too many times.');
}

// ---------------------------------------------------------------- robots.txt (RFC 9309)

interface RobotsGroup {
  agents: string[];
  rules: { allow: boolean; path: string }[];
}

export function parseRobots(text: string): RobotsGroup[] {
  const groups: RobotsGroup[] = [];
  let current: RobotsGroup | null = null;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const idx = line.indexOf(':');
    if (idx < 0) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();
    if (key === 'user-agent') {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else if ((key === 'allow' || key === 'disallow') && current) {
      current.rules.push({ allow: key === 'allow', path: value });
      lastWasAgent = false;
    } else {
      lastWasAgent = false;
    }
  }
  return groups;
}

/**
 * Robots path pattern match with "*" wildcards and an optional "$" end anchor.
 * Implemented as a linear left-to-right segment scan (not a regex), so a
 * hostile robots.txt with many wildcards cannot stall the server.
 */
export function ruleMatches(pattern: string, path: string): number {
  if (!pattern) return -1;
  const anchored = pattern.endsWith('$');
  const parts = (anchored ? pattern.slice(0, -1) : pattern).replace(/\*+/g, '*').split('*');
  if (parts.length > 50) return -1; // absurd rule: ignore it
  if (!path.startsWith(parts[0])) return -1;
  let pos = parts[0].length;
  if (parts.length === 1) return !anchored || path.length === pos ? pattern.length : -1;
  for (let k = 1; k < parts.length - 1; k++) {
    const idx = path.indexOf(parts[k], pos);
    if (idx < 0) return -1;
    pos = idx + parts[k].length;
  }
  const last = parts[parts.length - 1];
  if (anchored) return path.length - last.length >= pos && path.endsWith(last) ? pattern.length : -1;
  return path.indexOf(last, pos) >= 0 ? pattern.length : -1;
}

export function robotsAllows(robotsText: string, path: string, agentToken = USER_AGENT_TOKEN): boolean {
  const groups = parseRobots(robotsText);
  const token = agentToken.toLowerCase();
  let chosen = groups.filter((g) => g.agents.some((a) => a !== '*' && token.includes(a)));
  if (!chosen.length) chosen = groups.filter((g) => g.agents.includes('*'));
  if (!chosen.length) return true;
  const rules = chosen.flatMap((g) => g.rules);
  let best = -1;
  let allowed = true;
  for (const r of rules) {
    if (!r.allow && r.path === '') continue;
    const len = ruleMatches(r.path, path);
    if (len > best || (len === best && r.allow)) {
      if (len >= 0) {
        best = len;
        allowed = r.allow;
      }
    }
  }
  return allowed;
}

async function checkRobots(url: URL, policy: NetPolicy, deadline: number): Promise<void> {
  let res: RawResponse;
  try {
    ({ res } = await safeGet(`${url.origin}/robots.txt`, { policy, maxBytes: 512 * 1024, timeoutMs: 8_000, deadline, accept: 'text/plain,*/*;q=0.5' }));
  } catch (e) {
    if (e instanceof UnsafeUrlError) throw e;
    throw new FetchFailed('robots_unreachable', "RBR could not check this website's robots.txt, so it did not fetch the page. Paste the job description or upload a screenshot instead.");
  }
  if (res.status >= 400 && res.status < 500) return; // no robots.txt: allowed
  if (res.status >= 500 || res.status === 0) {
    throw new FetchFailed('robots_unreachable', "This website's robots.txt is unavailable right now, so RBR did not fetch the page. Paste the job description or upload a screenshot instead.");
  }
  if (!robotsAllows(res.body.toString('utf8'), `${url.pathname}${url.search}`)) {
    throw new FetchFailed('robots_disallowed', 'This website asks automated tools not to fetch that page, so RBR respected that. Paste the job description or upload a screenshot instead.');
  }
}

function decodeBody(body: Buffer, contentType: string): string {
  const declared = /charset\s*=\s*["']?([\w-]+)/i.exec(contentType)?.[1];
  const sniffed = /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(body.subarray(0, 2048).toString('latin1'))?.[1];
  for (const cs of [declared, sniffed, 'utf-8']) {
    if (!cs) continue;
    try {
      return new TextDecoder(cs.toLowerCase()).decode(body);
    } catch {
      /* unknown charset label */
    }
  }
  return body.toString('utf8');
}

export interface FetchJobOptions {
  /** Run HTML extraction in a worker thread (default true). */
  isolate?: boolean;
  /** Overall time budget for robots.txt, redirects and the page (default 25 s). */
  totalTimeoutMs?: number;
}

export async function fetchJobListing(rawUrl: string, policy: NetPolicy = strictPolicy, opts: FetchJobOptions = {}): Promise<FetchedListing> {
  const deadline = Date.now() + (opts.totalTimeoutMs ?? 25_000);
  const first = checkUrlShape(rawUrl, policy);
  await checkRobots(first, policy, deadline);
  const { url, res } = await safeGet(first.toString(), { policy, deadline });
  if (url.origin !== first.origin) await checkRobots(url, policy, deadline);
  if (res.status === 401 || res.status === 403) throw new FetchFailed('access_denied', 'That website refused the request (it may require signing in or block automated tools). RBR will not work around that. Paste the job description or upload a screenshot instead.');
  if (res.status === 429) throw new FetchFailed('rate_limited', 'That website is limiting requests right now. Paste the job description or try again later.');
  if (res.status === 404 || res.status === 410) throw new FetchFailed('not_found', 'That page does not exist (it may have been taken down).');
  if (res.status !== 200) throw new FetchFailed('http_error', `The website answered with status ${res.status}.`);
  const contentType = String(res.headers['content-type'] ?? '');
  if (!/text\/html|application\/xhtml\+xml|text\/plain/i.test(contentType)) {
    throw new FetchFailed('unsupported_content', 'That link is not a web page RBR can read. Paste the job description instead.');
  }
  let listing;
  try {
    listing = await extractListingIsolated(decodeBody(res.body, contentType), contentType, { isolate: opts.isolate ?? true });
  } catch {
    throw new FetchFailed('unreadable_page', 'RBR could not read that page in reasonable time. Paste the job description or upload a screenshot instead.');
  }
  if (listing.loginWall) throw new FetchFailed('login_required', 'That page appears to require signing in. RBR does not log in to websites for you. Paste the job description or upload a screenshot instead.');
  if (listing.text.length < 80) throw new FetchFailed('no_content', 'RBR could not find a job description on that page (it may be built with JavaScript). Paste the job description or upload a screenshot instead.');
  return {
    url: first.toString(),
    finalUrl: url.toString(),
    title: listing.title.slice(0, 300),
    company: listing.company.slice(0, 200),
    text: listing.text,
    method: listing.method,
    fetchedAt: new Date().toISOString(),
  };
}
