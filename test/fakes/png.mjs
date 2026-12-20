// Small PNGs for tests, built from scratch so each test can break one thing.
import { crc32, deflateSync } from 'node:zlib';

/** One PNG chunk with its right checksum. @param {string} type @param {Uint8Array | string} [data] */
export function chunk(type, data = '') {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), Buffer.from(data)]);
  const len = Buffer.alloc(4), crc = Buffer.alloc(4);
  len.writeUInt32BE(body.length - 4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

export const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** An IHDR chunk: 8-bit grey unless told otherwise. */
export function ihdr(width, height, { depth = 8, color = 0, interlace = 0 } = {}) {
  const b = Buffer.alloc(13);
  b.writeUInt32BE(width, 0); b.writeUInt32BE(height, 4);
  b[8] = depth; b[9] = color; b[12] = interlace;
  return chunk('IHDR', b);
}

/**
 * A one-row grey PNG whose pixels are the bytes of `pixels`. `extra`: chunks put before IDAT.
 * @param {string} [pixels] @param {{ extra?: Buffer[], interlace?: number, idat?: Buffer }} [opts]
 */
export function png(pixels = 'plain', { extra = [], interlace = 0, idat = deflateSync(Buffer.from(`\0${pixels}`)) } = {}) {
  return Buffer.concat([SIGNATURE, ihdr(pixels.length, 1, { interlace }), ...extra, chunk('IDAT', idat), chunk('IEND')]);
}
