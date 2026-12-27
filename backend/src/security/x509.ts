/**
 * Minimal X.509 certificate issuance for the agent CA.
 *
 * Node can parse certificates (crypto.X509Certificate) but has no API to
 * create them, and the agent PKI only ever needs one shape: an ECDSA P-384
 * issuer signing a CA, server, client or command certificate. This module DER-encodes
 * exactly that, so no third-party crypto dependency is needed. Keys, hashing
 * and signatures all come from node:crypto.
 */
import crypto, { type KeyObject } from 'node:crypto';

// ---- DER primitives ----

function len(n: number): Buffer {
  if (n < 0x80) return Buffer.from([n]);
  const bytes: number[] = [];
  for (let v = n; v > 0; v >>= 8) bytes.unshift(v & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function tlv(tag: number, ...content: Buffer[]): Buffer {
  const body = Buffer.concat(content);
  return Buffer.concat([Buffer.from([tag]), len(body.length), body]);
}

const seq = (...c: Buffer[]) => tlv(0x30, ...c);
const set = (...c: Buffer[]) => tlv(0x31, ...c);
const octets = (b: Buffer) => tlv(0x04, b);
const explicit = (n: number, b: Buffer) => tlv(0xa0 | n, b);

/** A positive INTEGER from big-endian bytes (minimal, sign-safe). */
function uint(bytes: Buffer): Buffer {
  let i = 0;
  while (i < bytes.length - 1 && bytes[i] === 0) i++;
  let b = bytes.subarray(i);
  if (b[0] & 0x80) b = Buffer.concat([Buffer.from([0]), b]);
  return tlv(0x02, b);
}

function smallInt(n: number): Buffer {
  return uint(Buffer.from([n]));
}

function oid(dotted: string): Buffer {
  const arcs = dotted.split('.').map(Number);
  const out: number[] = [40 * arcs[0] + arcs[1]];
  for (const arc of arcs.slice(2)) {
    const chunk: number[] = [arc & 0x7f];
    for (let v = Math.floor(arc / 128); v > 0; v = Math.floor(v / 128)) chunk.unshift(0x80 | (v & 0x7f));
    out.push(...chunk);
  }
  return tlv(0x06, Buffer.from(out));
}

function bitString(bytes: Buffer, unusedBits = 0): Buffer {
  return tlv(0x03, Buffer.from([unusedBits]), bytes);
}

function time(d: Date): Buffer {
  const iso = d.toISOString().replace(/[-:T]/g, '').slice(0, 14) + 'Z'; // YYYYMMDDHHMMSSZ
  // RFC 5280 §4.1.2.5: UTCTime through 2049, GeneralizedTime from 2050.
  return d.getUTCFullYear() < 2050 ? tlv(0x17, Buffer.from(iso.slice(2))) : tlv(0x18, Buffer.from(iso));
}

const BOOL_TRUE = Buffer.from([0x01, 0x01, 0xff]);

// ---- X.509 structures ----

const OID = {
  ecdsaWithSHA384: '1.2.840.10045.4.3.3',
  commonName: '2.5.4.3',
  organization: '2.5.4.10',
  subjectKeyIdentifier: '2.5.29.14',
  keyUsage: '2.5.29.15',
  subjectAltName: '2.5.29.17',
  basicConstraints: '2.5.29.19',
  authorityKeyIdentifier: '2.5.29.35',
  extKeyUsage: '2.5.29.37',
  serverAuth: '1.3.6.1.5.5.7.3.1',
  clientAuth: '1.3.6.1.5.5.7.3.2',
  codeSigning: '1.3.6.1.5.5.7.3.3',
};

function name(commonName: string): Buffer {
  const attr = (type: string, value: string) => set(seq(oid(type), tlv(0x0c, Buffer.from(value, 'utf8'))));
  return seq(attr(OID.organization, 'Nexora'), attr(OID.commonName, commonName));
}

function extension(id: string, critical: boolean, value: Buffer): Buffer {
  return critical ? seq(oid(id), BOOL_TRUE, octets(value)) : seq(oid(id), octets(value));
}

/** KeyUsage bits, numbered as in RFC 5280 (bit 0 = digitalSignature). */
function keyUsage(bits: number[]): Buffer {
  let value = 0;
  for (const b of bits) value |= 0x80 >> b;
  let unused = 0;
  while (unused < 7 && !(value & (1 << unused))) unused++;
  return bitString(Buffer.from([value]), unused);
}

/** Subject key identifier: SHA-1 of the encoded public key (RFC 7093 style). */
export function keyIdentifier(spki: Buffer): Buffer {
  return crypto.createHash('sha1').update(spki).digest();
}

/** `command` signs what an agent's operator is asked to do. */
export type CertProfile = 'ca' | 'server' | 'client' | 'command';

const PURPOSE = { server: OID.serverAuth, client: OID.clientAuth, command: OID.codeSigning };

export interface IssueOptions {
  profile: CertProfile;
  subject: string;
  subjectKey: KeyObject;
  issuer: string;
  issuerKey: KeyObject;
  /** Public key of the issuer, for the authority key identifier. */
  issuerPublicKey: KeyObject;
  notBefore: Date;
  notAfter: Date;
  /** dNSName subject alternative names (server certificates). */
  dnsNames?: string[];
  serial?: Buffer;
}

/** Issue a certificate and return it as PEM. */
export function issueCertificate(opts: IssueOptions): string {
  if (opts.issuerKey.asymmetricKeyType !== 'ec' || opts.issuerKey.asymmetricKeyDetails?.namedCurve !== 'secp384r1') {
    throw new Error('issuer key must be ECDSA P-384');
  }
  const spki = opts.subjectKey.export({ type: 'spki', format: 'der' });
  const issuerSpki = opts.issuerPublicKey.export({ type: 'spki', format: 'der' });
  const serial = opts.serial ?? crypto.randomBytes(16);
  serial[0] &= 0x7f;

  const exts: Buffer[] = [];
  if (opts.profile === 'ca') {
    exts.push(extension(OID.basicConstraints, true, seq(BOOL_TRUE, smallInt(0))));
    exts.push(extension(OID.keyUsage, true, keyUsage([0, 5, 6]))); // digitalSignature, keyCertSign, cRLSign
  } else {
    exts.push(extension(OID.basicConstraints, true, seq()));
    exts.push(extension(OID.keyUsage, true, keyUsage([0]))); // digitalSignature
    exts.push(extension(OID.extKeyUsage, false, seq(oid(PURPOSE[opts.profile]))));
  }
  if (opts.dnsNames?.length) {
    exts.push(extension(OID.subjectAltName, false, seq(...opts.dnsNames.map((d) => tlv(0x82, Buffer.from(d, 'ascii'))))));
  }
  exts.push(extension(OID.subjectKeyIdentifier, false, octets(keyIdentifier(spki))));
  exts.push(extension(OID.authorityKeyIdentifier, false, seq(tlv(0x80, keyIdentifier(issuerSpki)))));

  const sigAlg = seq(oid(OID.ecdsaWithSHA384));
  const tbs = seq(
    explicit(0, smallInt(2)), // v3
    uint(serial),
    sigAlg,
    name(opts.issuer),
    seq(time(opts.notBefore), time(opts.notAfter)),
    name(opts.subject),
    spki,
    explicit(3, seq(...exts)),
  );
  const signature = crypto.sign('sha384', tbs, opts.issuerKey); // DER ECDSA-Sig-Value
  const der = seq(tbs, sigAlg, bitString(signature));
  const b64 = der.toString('base64').replace(/(.{64})/g, '$1\n').trimEnd();
  return `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n`;
}

/** SHA-256 fingerprint in Node's `fingerprint256` format (AA:BB:…, uppercase). */
export function fingerprint(pem: string): string {
  return new crypto.X509Certificate(pem).fingerprint256;
}
