import dns from 'node:dns';
import net from 'node:net';
import { config } from '../config';

/**
 * Where Nexora may connect to when the address was typed into the dashboard.
 * The local network is open, because that is where a homelab's services are.
 * What stays closed are places a person has no reason to name, but where a
 * request from this machine is trusted more than one from outside.
 */

/** Link-local, which holds the metadata service of cloud machines, and "any address". */
const never = new net.BlockList();
never.addSubnet('169.254.0.0', 16, 'ipv4');
never.addSubnet('0.0.0.0', 8, 'ipv4');
never.addSubnet('fe80::', 10, 'ipv6');
never.addAddress('::', 'ipv6');
never.addAddress('fd00:ec2::254', 'ipv6');

/** Nexora itself, and whatever listens only for programs next to it. */
const loopback = new net.BlockList();
loopback.addSubnet('127.0.0.0', 8, 'ipv4');
loopback.addAddress('::1', 'ipv6');

/** Why an IP address is off limits, or null when it is fine. IPv4 inside IPv6 counts as IPv4. */
export function refusal(address: string): string | null {
  const family = net.isIP(address) === 6 ? 'ipv6' : 'ipv4';
  if (never.check(address, family)) return `points at ${address}, where Nexora does not send anything`;
  if (config.deploymentProfile !== 'development' && loopback.check(address, family)) {
    return `points at Nexora's own machine or container (${address}); use the address the service has in your network`;
  }
  return null;
}

export class RefusedAddressError extends Error {}

/** Throws when a URL names a refused IP address directly. Node looks up only names, so `guardedLookup` never sees these. */
export function checkUrlAddress(url: URL): void {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const refused = net.isIP(host) ? refusal(host) : null;
  if (refused) throw new RefusedAddressError(refused);
}

/**
 * A `lookup` for http.request. The addresses it checks are the ones the
 * connection then uses, so a name cannot change its answer in between.
 */
export const guardedLookup: net.LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, options, (err: NodeJS.ErrnoException | null, found: string | dns.LookupAddress[], family?: number) => {
    if (!err) {
      for (const address of typeof found === 'string' ? [found] : found.map((a) => a.address)) {
        const refused = refusal(address);
        if (refused) return callback(new RefusedAddressError(refused), found, family);
      }
    }
    callback(err, found, family);
  });
};
