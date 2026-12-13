import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { Readable } from 'node:stream';

function bareHost(hostname) {
  return String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
}

export function isLoopbackHostname(hostname) {
  const h = bareHost(hostname);
  return h === 'localhost' || h === '::1' || (net.isIPv4(h) && h.startsWith('127.'));
}

// Only ordinary global unicast destinations are eligible for remote requests.
// In particular, mapped IPv6, NAT64 and transition prefixes never reach a socket.
const special = new net.BlockList();
for (const [ip, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['168.63.129.16', 32], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) special.addSubnet(ip, bits, 'ipv4');
for (const [ip, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]) {
  special.addSubnet(ip, bits, 'ipv6');
}

export function isPrivateHostname(hostname) {
  const h = bareHost(hostname);
  if (net.isIPv4(h)) return special.check(h, 'ipv4');
  if (net.isIPv6(h)) return !/^[23][0-9a-f]{3}:/.test(h) || special.check(h, 'ipv6');
  return !h.includes('.') || /\.(localhost|local|internal|home\.arpa)$/.test(h);
}

export function tryParseUrl(raw) {
  if (typeof raw !== 'string' || !raw || raw.length > 4096) return null;
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

export function allowedEndpoint(url) {
  if (!url || url.username || url.password || url.search || url.hash) return false;
  if (isLoopbackHostname(url.hostname)) return ['http:', 'https:'].includes(url.protocol);
  return url.protocol === 'https:' && !isPrivateHostname(url.hostname);
}

// This callback is the socket's resolver. TLS still verifies the original hostname,
// and there is no subsequent DNS lookup between validation and connection.
export function checkedLookup(localOnly, resolve = dns.lookup) {
  return (name, options, callback) => {
    resolve(name, { all: true }, (err, records) => {
      if (err) return callback(err);
      if (!records.length || records.some(({ address, family }) =>
        !net.isIP(address) || net.isIP(address) !== family ||
        (localOnly ? !isLoopbackHostname(address) : isPrivateHostname(address)))) {
        return callback(new Error('Destination address is not allowed'));
      }
      if (options.all) callback(null, records);
      else callback(null, records[0].address, records[0].family);
    });
  };
}

// Single-hop transport. Media callers validate each redirect separately.
export function requestUrl(input, { method, headers, body, signal, redirect, allowLoopback = false } = {}) {
  const url = new URL(input);
  const local = allowLoopback && isLoopbackHostname(url.hostname);
  if (url.username || url.password || (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) ||
      (!local && isPrivateHostname(url.hostname))) {
    throw new Error('Destination URL is not allowed');
  }
  const transport = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = transport.request(url, {
      method, headers, signal, agent: false, lookup: checkedLookup(local),
    }, (res) => {
      const status = res.statusCode;
      if (status < 200 || status > 599) {
        res.destroy();
        return reject(new Error('Invalid HTTP status'));
      }
      if (status >= 300 && status < 400 && redirect !== 'manual') {
        res.destroy();
        return reject(new Error('Provider redirects are not allowed'));
      }
      const noBody = [204, 205, 304].includes(status);
      if (noBody) res.resume();
      resolve(new Response(noBody ? null : Readable.toWeb(res), {
        status, headers: res.headers,
      }));
    });
    req.on('error', reject);
    req.end(body);
  });
}
