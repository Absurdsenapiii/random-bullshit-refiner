// Network guard for user-supplied URLs (job listings). Prevents SSRF by:
//  - allowing only http(s) on standard ports, without embedded credentials
//  - resolving DNS ourselves and refusing any non-public address
//  - pinning the connection to the validated address (lookup hook), so a
//    second DNS answer cannot redirect us to an internal service (rebinding)
// Redirects are followed manually by the fetcher and every hop is re-checked.

import { BlockList, isIP } from 'node:net';
import { lookup as dnsLookup } from 'node:dns';
import type { LookupAddress } from 'node:dns';

// Separate lists: a BlockList also matches IPv4 addresses against IPv4-mapped
// IPv6 rules, so mixing families would make "::ffff:0:0/96" block all of IPv4.
const blockedV4 = new BlockList();
const blockedV6 = new BlockList();
// IPv4 special-purpose ranges (RFC 6890 and friends)
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  blockedV4.addSubnet(net, prefix, 'ipv4');
}
// IPv6 special-purpose ranges (IPv4-mapped addresses are decoded and checked as IPv4)
for (const [net, prefix] of [
  ['::', 96], // unspecified, loopback and the deprecated IPv4-compatible range
  ['64:ff9b::', 96], // NAT64
  ['64:ff9b:1::', 48],
  ['100::', 64],
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16], // 6to4
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
] as const) {
  blockedV6.addSubnet(net, prefix, 'ipv6');
}

/** Expand an IPv6 address to eight 16-bit groups (handles "::" and embedded IPv4). */
function ipv6Groups(address: string): number[] | null {
  let a = address.toLowerCase().replace(/%.*$/, '');
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(a);
  if (v4) {
    const p = v4[1].split('.').map(Number);
    a = a.slice(0, -v4[1].length) + `${((p[0] << 8) | p[1]).toString(16)}:${((p[2] << 8) | p[3]).toString(16)}`;
  }
  const [head, tail] = a.split('::');
  const h = head ? head.split(':') : [];
  const t = tail !== undefined ? (tail ? tail.split(':') : []) : [];
  const groups = tail !== undefined ? [...h, ...Array(8 - h.length - t.length).fill('0'), ...t] : h;
  if (groups.length !== 8) return null;
  const nums = groups.map((g) => Number.parseInt(g, 16));
  return nums.every((n) => Number.isFinite(n) && n >= 0 && n <= 0xffff) ? nums : null;
}

/** True when the address is a normal, publicly routable unicast address. */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !blockedV4.check(address, 'ipv4');
  if (family === 6) {
    const g = ipv6Groups(address);
    if (!g) return false;
    // IPv4-mapped (::ffff:a.b.c.d, also written ::ffff:7f00:1): judge the IPv4 address.
    if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) {
      return isPublicAddress(`${g[6] >> 8}.${g[6] & 0xff}.${g[7] >> 8}.${g[7] & 0xff}`);
    }
    return !blockedV6.check(address.replace(/%.*$/, ''), 'ipv6');
  }
  return false;
}

export interface NetPolicy {
  allowedPorts: number[];
  isAddressAllowed: (address: string) => boolean;
  resolve: (hostname: string) => Promise<LookupAddress[]>;
}

export const strictPolicy: NetPolicy = {
  allowedPorts: [80, 443],
  isAddressAllowed: isPublicAddress,
  resolve: (hostname) =>
    new Promise((resolveFn, reject) => {
      dnsLookup(hostname, { all: true, verbatim: true }, (err, addresses) => (err ? reject(err) : resolveFn(addresses)));
    }),
};

export class UnsafeUrlError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const BLOCKED_HOST_SUFFIXES = ['.localhost', '.local', '.internal', '.intranet', '.lan', '.home', '.corp', '.home.arpa'];

/** Static checks on a URL before any network activity. Returns the parsed URL. */
export function checkUrlShape(raw: string, policy: NetPolicy = strictPolicy): URL {
  let url: URL;
  try {
    url = new URL(String(raw).trim());
  } catch {
    throw new UnsafeUrlError('invalid_url', 'That does not look like a valid web address.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new UnsafeUrlError('unsupported_scheme', 'Only http:// and https:// job listing links are supported.');
  }
  if (url.username || url.password) {
    throw new UnsafeUrlError('credentials_in_url', 'Links containing usernames or passwords are not accepted.');
  }
  const port = url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80;
  if (!policy.allowedPorts.includes(port)) {
    throw new UnsafeUrlError('port_not_allowed', 'Only links on the standard web ports (80 and 443) are accepted.');
  }
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host || host === 'localhost' || BLOCKED_HOST_SUFFIXES.some((s) => host.endsWith(s)) || !host.includes('.') && !isIP(host)) {
    throw new UnsafeUrlError('private_host', 'Links to local or internal network names are not accepted.');
  }
  if (isIP(host) && !policy.isAddressAllowed(host)) {
    throw new UnsafeUrlError('private_address', 'Links to private, local or reserved network addresses are not accepted.');
  }
  return url;
}

/** Resolve a hostname and require every answer to be allowed. Returns the first allowed address. */
export async function resolveSafely(hostname: string, policy: NetPolicy = strictPolicy): Promise<LookupAddress> {
  const host = hostname.replace(/^\[|\]$/g, '');
  const family = isIP(host);
  if (family) {
    if (!policy.isAddressAllowed(host)) throw new UnsafeUrlError('private_address', 'That address is not publicly routable.');
    return { address: host, family };
  }
  let answers: LookupAddress[];
  try {
    answers = await policy.resolve(host);
  } catch {
    throw new UnsafeUrlError('dns_failed', 'Could not find that website (DNS lookup failed).');
  }
  if (!answers.length) throw new UnsafeUrlError('dns_failed', 'Could not find that website (no DNS answers).');
  // Refuse if ANY answer is internal: mixed answers are a classic rebinding trick.
  if (answers.some((a) => !policy.isAddressAllowed(a.address))) {
    throw new UnsafeUrlError('private_address', 'That website resolves to a private or reserved network address.');
  }
  return answers[0];
}

/** A `lookup` implementation for http.request that only ever returns the pre-validated address. */
export function pinnedLookup(pinned: LookupAddress) {
  return (
    _hostname: string,
    options: { all?: boolean } | number | undefined,
    callback: (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void,
  ) => {
    const all = typeof options === 'object' && options?.all;
    if (all) callback(null, [pinned]);
    else callback(null, pinned.address, pinned.family);
  };
}
