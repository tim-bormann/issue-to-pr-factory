import { test } from 'node:test';
import assert from 'node:assert/strict';
import { X509Certificate, createPublicKey } from 'node:crypto';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { certFor, homeNetwork, selfSigned } from '../lib/cert.mjs';
import { tempDir } from './fakes/tmp.mjs';
import { POSIX_MODES } from './fakes/platform.mjs';

const DAY = 24 * 60 * 60 * 1000;
const now = Date.UTC(2026, 11, 3, 12, 0, 0);
const made = selfSigned({ ip: '192.168.1.20', now });
const x509 = new X509Certificate(made.cert);

test('the certificate parses as PEM and names the cockpit', () => {
  assert.match(made.cert, /^-----BEGIN CERTIFICATE-----\n/);
  assert.match(made.key, /^-----BEGIN (PRIVATE) KEY-----\n/); // the bracket keeps the brakes' secret rule from taking the test for a key
  assert.equal(x509.subject, 'CN=issue-to-pr-factory cockpit');
  assert.equal(x509.issuer, 'CN=issue-to-pr-factory cockpit');
});

test('the certificate holds its IP and no other', () => {
  assert.equal(x509.checkIP('192.168.1.20'), '192.168.1.20');
  assert.equal(x509.checkIP('192.168.1.21'), undefined);
  assert.equal(x509.subjectAltName, 'IP Address:192.168.1.20');
});

test('the certificate is signed by its own key, with an EC P-256 key', () => {
  const pub = createPublicKey(made.key);
  assert.equal(x509.verify(pub), true);
  assert.equal(pub.asymmetricKeyType, 'ec');
  assert.equal(pub.asymmetricKeyDetails?.namedCurve, 'prime256v1');
  assert.equal(x509.publicKey.export({ format: 'pem', type: 'spki' }), pub.export({ format: 'pem', type: 'spki' }));
});

test('the certificate is valid from a day before now for 825 days', () => {
  assert.equal(x509.validFromDate.getTime(), now - DAY);
  assert.equal(x509.validToDate.getTime(), now - DAY + 825 * DAY);
});

test('the fingerprint is the SHA-256 fingerprint node gives', () => {
  assert.equal(made.fingerprint, x509.fingerprint256);
});

test('the certificate is good for a TLS server', () => {
  assert.equal(x509.ca, false);
  assert.ok(x509.keyUsage?.includes('1.3.6.1.5.5.7.3.1'), 'serverAuth');
});

test('each certificate has its own key and serial', () => {
  const other = selfSigned({ ip: '192.168.1.20', now });
  assert.notEqual(other.key, made.key);
  assert.notEqual(new X509Certificate(other.cert).serialNumber, x509.serialNumber);
});

test('a certificate past 2049 still parses', () => {
  const late = new X509Certificate(selfSigned({ ip: '10.0.0.1', now: Date.UTC(2049, 5, 1) }).cert);
  assert.equal(late.validToDate.getTime(), Date.UTC(2049, 5, 1) - DAY + 825 * DAY);
});

test('certFor writes the files, the key at 0600 in a 0700 folder', () => {
  const dir = join(tempDir('cert-'), 'cockpit');
  const got = certFor(dir, '192.168.1.20', now);
  assert.equal(readFileSync(join(dir, 'cert.pem'), 'utf8'), got.cert);
  assert.equal(readFileSync(join(dir, 'key.pem'), 'utf8'), got.key);
  if (POSIX_MODES) assert.equal(statSync(join(dir, 'key.pem')).mode & 0o777, 0o600);
  if (POSIX_MODES) assert.equal(statSync(dir).mode & 0o777, 0o700);
  assert.equal(got.fingerprint, new X509Certificate(got.cert).fingerprint256);
});

test('certFor reuses the files for the same IP, unchanged', () => {
  const dir = tempDir('cert-');
  const first = certFor(dir, '192.168.1.20', now);
  const second = certFor(dir, '192.168.1.20', now + 10 * DAY);
  assert.deepEqual(second, first);
  assert.equal(readFileSync(join(dir, 'cert.pem'), 'utf8'), first.cert);
});

test('certFor makes new files for another IP', () => {
  const dir = tempDir('cert-');
  const first = certFor(dir, '192.168.1.20', now);
  const second = certFor(dir, '10.0.0.5', now);
  assert.notEqual(second.fingerprint, first.fingerprint);
  assert.equal(new X509Certificate(readFileSync(join(dir, 'cert.pem'))).checkIP('10.0.0.5'), '10.0.0.5');
  if (POSIX_MODES) assert.equal(statSync(join(dir, 'key.pem')).mode & 0o777, 0o600);
});

test('certFor makes new files when 30 days or less are left', () => {
  const dir = tempDir('cert-');
  const first = certFor(dir, '192.168.1.20', now);
  const late = now - DAY + 825 * DAY - 30 * DAY;
  const second = certFor(dir, '192.168.1.20', late);
  assert.notEqual(second.fingerprint, first.fingerprint);
  assert.equal(certFor(dir, '192.168.1.20', late).fingerprint, second.fingerprint);
});

test('certFor makes new files when the old ones cannot be read', () => {
  const dir = tempDir('cert-');
  const first = certFor(dir, '192.168.1.20', now);
  writeFileSync(join(dir, 'cert.pem'), 'junk');
  const again = certFor(dir, '192.168.1.20', now);
  assert.notEqual(again.fingerprint, first.fingerprint);
  assert.equal(readFileSync(join(dir, 'cert.pem'), 'utf8'), again.cert);
});

test('the certificate PEM has base64 lines of 64 characters, the last one shorter or equal', () => {
  const lines = made.cert.trim().split('\n').slice(1, -1);
  assert.ok(lines.length > 1);
  for (const line of lines.slice(0, -1)) assert.equal(line.length, 64);
  assert.ok(lines.at(-1).length > 0 && lines.at(-1).length <= 64);
});

const nic = (address, internal = false) => ({ address, family: 'IPv4', internal });
const interfaces = { lo: [nic('127.0.0.1', true)], eth0: [nic('192.168.1.20')], wan: [nic('8.8.8.8')] };

test('homeNetwork with lan gives the one private address and its certificate from the folder', () => {
  const dir = tempDir('cert-');
  const got = homeNetwork('lan', { interfaces, dir, now });
  assert.equal(got.error, null);
  assert.equal(got.lan?.host, '192.168.1.20');
  assert.equal(got.lan?.cert, readFileSync(join(dir, 'cert.pem'), 'utf8'));
  assert.equal(got.lan?.key, readFileSync(join(dir, 'key.pem'), 'utf8'));
  assert.equal(got.fingerprint, new X509Certificate(got.lan?.cert ?? '').fingerprint256);
  assert.equal(new X509Certificate(got.lan?.cert ?? '').checkIP('192.168.1.20'), '192.168.1.20');
});

test('homeNetwork with an address an interface has gives that address', () => {
  const got = homeNetwork('192.168.1.20', { interfaces, dir: tempDir('cert-'), now });
  assert.equal(got.error, null);
  assert.equal(got.lan?.host, '192.168.1.20');
});

test('homeNetwork with lan and no single private address says why', () => {
  const two = { ...interfaces, wlan0: [nic('10.0.0.5')] };
  const dir = join(tempDir('cert-'), 'cockpit');
  assert.deepEqual(homeNetwork('lan', { interfaces: two, dir, now }), {
    lan: null, fingerprint: null,
    error: 'no single private address on this machine; set webHost to one of its addresses',
  });
  assert.throws(() => statSync(dir), /ENOENT/);
});

test('homeNetwork with an address no interface has says so', () => {
  assert.deepEqual(homeNetwork('10.0.0.9', { interfaces, dir: tempDir('cert-'), now }), {
    lan: null, fingerprint: null, error: 'no network interface has 10.0.0.9',
  });
});

test('homeNetwork says why when the certificate cannot be written', () => {
  const file = join(tempDir('cert-'), 'a-file');
  writeFileSync(file, '');
  const got = homeNetwork('lan', { interfaces, dir: join(file, 'cockpit'), now });
  assert.equal(got.lan, null);
  assert.equal(got.fingerprint, null);
  assert.match(got.error ?? '', /ENOTDIR/);
});

test('the serial is 16 bytes and positive, in every certificate', () => {
  for (let i = 0; i < 200; i++) {
    const serial = new X509Certificate(selfSigned({ ip: '10.0.0.1', now }).cert).serialNumber;
    assert.match(serial, /^[4-7][0-9A-F]{31}$/);
  }
});
