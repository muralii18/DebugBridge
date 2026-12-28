import dns from 'dns/promises';
import net from 'net';
import { AutomationSecurityError } from './errors';
import { AutomationSecurityPolicy } from './types';

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:']);
const ALLOWED_HTTP_METHODS = new Set([
  'GET',
  'HEAD',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'OPTIONS',
]);

const BLOCKED_METADATA_HOSTNAMES = new Set([
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
  '169.254.169.254',
  'fd00:ec2::254',
]);

const SENSITIVE_QUERY_KEYS = new Set([
  'token',
  'access_token',
  'refresh_token',
  'id_token',
  'password',
  'passwd',
  'pwd',
  'secret',
  'api_key',
  'apikey',
  'x-api-key',
  'key',
  'auth',
  'authorization',
  'cookie',
  'jwt',
  'csrf',
  'session',
  'sid',
  'sig',
  'signature',
]);

const stripIpv6Brackets = (host: string): string =>
  host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;

const ipv4ToInt = (ip: string): number | null => {
  const parts = ip.split('.');
  if (parts.length !== 4) {
    return null;
  }
  let result = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const num = Number(part);
    if (num < 0 || num > 255) return null;
    result = ((result << 8) | num) >>> 0;
  }
  return result;
};

const inCidr4 = (ipInt: number, networkIp: string, prefixLen: number): boolean => {
  const netInt = ipv4ToInt(networkIp);
  if (netInt === null) return false;
  const mask = prefixLen === 0 ? 0 : (0xffffffff << (32 - prefixLen)) >>> 0;
  return (ipInt & mask) === (netInt & mask);
};

const extractMappedIpv4 = (ipv6: string): string | null => {
  const lower = ipv6.toLowerCase();
  if (!lower.startsWith('::ffff:')) {
    return null;
  }
  const suffix = lower.slice('::ffff:'.length);
  if (net.isIPv4(suffix)) {
    return suffix;
  }
  const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(suffix);
  if (!hexMatch) {
    return null;
  }
  const hi = parseInt(hexMatch[1], 16);
  const lo = parseInt(hexMatch[2], 16);
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
};

const isBlockedIpAddress = (
  rawIp: string,
  options: { allowLoopback127: boolean }
): { blocked: boolean; reason?: string } => {
  const ip = stripIpv6Brackets(rawIp).toLowerCase();

  if (net.isIPv4(ip)) {
    const ipInt = ipv4ToInt(ip);
    if (ipInt === null) {
      return { blocked: true, reason: 'Invalid IPv4 address.' };
    }

    if (inCidr4(ipInt, '169.254.0.0', 16)) {
      return {
        blocked: true,
        reason: 'Link-local / cloud metadata IPv4 destinations are prohibited.',
      };
    }

    if (inCidr4(ipInt, '127.0.0.0', 8)) {
      if (options.allowLoopback127 && ip === '127.0.0.1') {
        return { blocked: false };
      }
      return {
        blocked: true,
        reason: 'Loopback IPv4 destinations are prohibited.',
      };
    }

    if (
      inCidr4(ipInt, '0.0.0.0', 8) ||
      inCidr4(ipInt, '10.0.0.0', 8) ||
      inCidr4(ipInt, '100.64.0.0', 10) ||
      inCidr4(ipInt, '172.16.0.0', 12) ||
      inCidr4(ipInt, '192.0.0.0', 24) ||
      inCidr4(ipInt, '192.0.2.0', 24) ||
      inCidr4(ipInt, '192.168.0.0', 16) ||
      inCidr4(ipInt, '198.18.0.0', 15) ||
      inCidr4(ipInt, '198.51.100.0', 24) ||
      inCidr4(ipInt, '203.0.113.0', 24) ||
      inCidr4(ipInt, '224.0.0.0', 4) ||
      inCidr4(ipInt, '240.0.0.0', 4)
    ) {
      return {
        blocked: true,
        reason: 'Private or reserved IPv4 network destinations are prohibited.',
      };
    }

    return { blocked: false };
  }

  if (net.isIPv6(ip)) {
    const mapped4 = extractMappedIpv4(ip);
    if (mapped4) {
      return isBlockedIpAddress(mapped4, options);
    }

    if (ip === '::' || ip === '::1') {
      return {
        blocked: true,
        reason: 'IPv6 loopback or unspecified address destinations are prohibited.',
      };
    }

    // Block deprecated IPv4-compatible IPv6 (::w.x.y.z or ::xxxx:yyyy) and IPv4-translated prefixes
    if (ip.startsWith('::') || ip.startsWith('64:ff9b:')) {
      return {
        blocked: true,
        reason: 'IPv4-embedded or transition IPv6 destinations are prohibited.',
      };
    }

    // Link-local fe80::/10, Site-local fec0::/10, Unique local fc00::/7, Multicast ff00::/8,
    // 6to4 tunneling 2002::/16, and Teredo 2001::/32
    const firstHextetMatch = /^([0-9a-f]{1,4}):/i.exec(ip);
    const firstWord = firstHextetMatch ? parseInt(firstHextetMatch[1], 16) : 0;
    const secondHextetMatch = /^[0-9a-f]{1,4}:([0-9a-f]{1,4})(?::|$)/i.exec(ip);
    const secondWord = secondHextetMatch ? parseInt(secondHextetMatch[1], 16) : -1;
    if (
      (firstWord & 0xffc0) === 0xfe80 ||
      (firstWord & 0xffc0) === 0xfec0 ||
      (firstWord & 0xfe00) === 0xfc00 ||
      (firstWord & 0xff00) === 0xff00 ||
      firstWord === 0x2002 ||
      (firstWord === 0x2001 && secondWord === 0x0000) ||
      (firstWord === 0x0100 && secondWord === 0x0000)
    ) {
      return {
        blocked: true,
        reason: 'Private, link-local, transition, or multicast IPv6 destinations are prohibited.',
      };
    }

    return { blocked: false };
  }

  return { blocked: true, reason: 'Unrecognized IP literal format.' };
};

const isHostInAllowlist = (parsed: URL, allowedHosts: string[]): boolean => {
  const hostnameLower = stripIpv6Brackets(parsed.hostname).toLowerCase();
  const effectivePort =
    parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
  const hostWithPort = `${hostnameLower}:${effectivePort}`;

  return allowedHosts.some((entry) => {
    const normalized = entry.trim().toLowerCase();
    if (!normalized || normalized === '*') {
      return false;
    }
    if (normalized.includes(':')) {
      return normalized === hostWithPort || normalized === parsed.host.toLowerCase();
    }
    return normalized === hostnameLower;
  });
};

export const validateHttpMethodAllowed = (method: string): void => {
  const upper = (method || '').toUpperCase();
  if (!ALLOWED_HTTP_METHODS.has(upper)) {
    throw new AutomationSecurityError(
      `HTTP method '${upper}' is not permitted in browser automation runs.`
    );
  }
};

/**
 * Validates any target navigation or network request URL against strict scheme,
 * credential, explicit allowlist, metadata endpoint, and private/loopback IP/DNS rules.
 */
export const validateAutomationTargetUrl = async (
  rawUrl: string,
  policy: AutomationSecurityPolicy
): Promise<URL> => {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new AutomationSecurityError('Invalid target URL format.');
  }

  if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) {
    throw new AutomationSecurityError(
      `Unsupported URL scheme '${parsed.protocol}'. Only HTTP and HTTPS are allowed.`
    );
  }

  if (parsed.username || parsed.password) {
    throw new AutomationSecurityError(
      'URLs containing embedded credentials are not permitted.'
    );
  }

  const normalizedHost = stripIpv6Brackets(parsed.hostname).toLowerCase();
  if (!normalizedHost) {
    throw new AutomationSecurityError('Target URL must include a valid host.');
  }

  if (BLOCKED_METADATA_HOSTNAMES.has(normalizedHost)) {
    throw new AutomationSecurityError(
      'Access to cloud metadata or internal hostnames is prohibited.'
    );
  }

  if (!policy.allowedHosts || policy.allowedHosts.length === 0) {
    throw new AutomationSecurityError(
      'Automation target rejected: no approved hosts are configured.'
    );
  }

  if (!isHostInAllowlist(parsed, policy.allowedHosts)) {
    throw new AutomationSecurityError(
      `Destination host '${parsed.host}' is not in the approved automation allowlist.`
    );
  }

  const canUseLoopbackTestException =
    policy.allowLoopbackTestHost === true && process.env.NODE_ENV !== 'production';

  if (net.isIP(normalizedHost)) {
    const ipCheck = isBlockedIpAddress(normalizedHost, {
      allowLoopback127: canUseLoopbackTestException,
    });
    if (ipCheck.blocked) {
      throw new AutomationSecurityError(
        ipCheck.reason || 'Destination IP address is prohibited.'
      );
    }
    return parsed;
  }

  if (normalizedHost === 'localhost' || normalizedHost.endsWith('.localhost')) {
    throw new AutomationSecurityError(
      'Localhost hostname destinations are prohibited unless explicit test IP 127.0.0.1 is used.'
    );
  }

  // Resolve DNS records so external hostnames resolving to internal/metadata IPs are rejected
  let resolvedRecords: Array<{ address: string }>;
  try {
    resolvedRecords = await dns.lookup(normalizedHost, { all: true });
  } catch {
    throw new AutomationSecurityError(
      `Could not resolve approved destination host '${normalizedHost}'.`
    );
  }

  if (!resolvedRecords || resolvedRecords.length === 0) {
    throw new AutomationSecurityError(
      `Destination host '${normalizedHost}' did not resolve to any addresses.`
    );
  }

  for (const record of resolvedRecords) {
    const ipCheck = isBlockedIpAddress(record.address, {
      allowLoopback127: false,
    });
    if (ipCheck.blocked) {
      throw new AutomationSecurityError(
        `Resolved IP for '${normalizedHost}' is prohibited (${ipCheck.reason}).`
      );
    }
  }

  return parsed;
};

/**
 * Strips credentials and sensitive query parameter values before logging or returning URLs.
 */
export const sanitizeUrlForDiagnostics = (rawUrl: string): string => {
  try {
    const parsed = new URL(rawUrl);
    if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) {
      return `${parsed.protocol}[REDACTED_URL]`;
    }
    parsed.username = '';
    parsed.password = '';

    const entries = Array.from(parsed.searchParams.entries());
    if (entries.length > 0) {
      const sanitizedParams = new URLSearchParams();
      for (const [k, v] of entries) {
        if (SENSITIVE_QUERY_KEYS.has(k.toLowerCase())) {
          sanitizedParams.append(k, '[REDACTED]');
        } else {
          sanitizedParams.append(k, v);
        }
      }
      parsed.search = sanitizedParams.toString();
    }
    if (parsed.hash && parsed.hash.length > 1) {
      const hashBody = parsed.hash.slice(1);
      if (hashBody.includes('=')) {
        const hashParams = new URLSearchParams(hashBody);
        let modifiedHash = false;
        for (const key of hashParams.keys()) {
          if (SENSITIVE_QUERY_KEYS.has(key.toLowerCase())) {
            hashParams.set(key, '[REDACTED]');
            modifiedHash = true;
          }
        }
        if (modifiedHash) {
          parsed.hash = `#${hashParams.toString()}`;
        }
      }
    }
    return parsed.toString();
  } catch {
    return '[REDACTED_URL]';
  }
};

/**
 * Redacts Authorization headers, Bearer/Basic tokens, Cookies, JWTs, API keys,
 * JSON secret fields, and registered sensitive form values from browser diagnostic text.
 */
export const redactSensitiveDiagnosticsText = (
  input: string,
  extraSensitiveValues: string[] = []
): string => {
  let output = String(input || '');

  for (const secret of extraSensitiveValues) {
    if (secret && secret.length >= 2) {
      output = output.split(secret).join('[REDACTED]');
    }
  }

  output = output
    .replace(/(bearer\s+)[A-Za-z0-9\-._~+/]+=*/gi, '$1[REDACTED]')
    .replace(/(basic\s+)[A-Za-z0-9+/=]+/gi, '$1[REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_JWT]')
    .replace(
      /((?:authorization|cookie|set-cookie|x-ml-api-key|ml_internal_api_key|ml_service_api_key|x-api-key|x-csrf-token|csrf_token)["']?\s*[:=]\s*["']?)[^\r\n,;"}']+(["']?)/gi,
      '$1[REDACTED]$2'
    )
    .replace(
      /((?:password|passwd|pwd|secret|api_key|apikey|access_token|refresh_token|id_token|token|session|sid)["']?\s*[:=]\s*["']?)[^"'\s,&;}]+(["']?)/gi,
      '$1[REDACTED]$2'
    );

  return output.slice(0, 1500);
};
