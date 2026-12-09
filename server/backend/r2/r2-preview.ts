import { PayloadTooLargeException, UnprocessableEntityException, UnsupportedMediaTypeException } from '@nestjs/common';
import type { Readable } from 'node:stream';
import sharp from 'sharp';

const imageLimit = 5 * 1024 * 1024;
const textLimit = 256 * 1024;
const textTypes = new Set(['text/plain', 'text/csv', 'application/json']);
const signatures: ReadonlyMap<string, (data: Buffer) => boolean> = new Map([
  ['image/png', data => data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))],
  ['image/jpeg', data => data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff],
  ['image/webp', data => data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP'],
  ['image/gif', data => ['GIF87a', 'GIF89a'].includes(data.toString('latin1', 0, 6))],
]);

export async function readR2Preview(object: { data: Readable; contentType: unknown; contentEncoding: unknown; length: unknown }) {
  const stream = object.data;
  try {
    const type = typeof object.contentType === 'string' ? object.contentType.split(';', 1)[0].trim().toLowerCase() : '';
    const signature = signatures.get(type);
    if (!signature && !textTypes.has(type)) {
      throw new UnsupportedMediaTypeException('CloudGate previews PNG, JPEG, WebP, GIF, plain text, CSV, and JSON. Download this file to open it.');
    }
    if (object.contentEncoding && object.contentEncoding !== 'identity') {
      throw new UnsupportedMediaTypeException('This file uses an encoded body. Download it to open it.');
    }
    const limit = signature ? imageLimit : textLimit;
    const rejectSize = () => new PayloadTooLargeException(`This file exceeds the ${signature ? '5 MiB image' : '256 KiB text'} preview limit.`);
    if (typeof object.length === 'string' && Number(object.length) > limit) throw rejectSize();
    const chunks: Buffer[] = [];
    let length = 0;
    for await (const chunk of stream) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      length += bytes.length;
      if (length > limit) throw rejectSize();
      chunks.push(bytes);
    }
    const bytes = Buffer.concat(chunks, length);
    if (signature) {
      if (!signature(bytes)) throw new UnprocessableEntityException('The file contents do not match the saved image type.');
      try {
        const data = await sharp(bytes, { limitInputPixels: 16_777_216, failOn: 'warning' })
          .rotate().resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true })
          .webp().toBuffer();
        return { data, type: 'image/webp' };
      } catch (error) {
        throw new UnprocessableEntityException('The image is damaged or too large to decode for preview.', { cause: error });
      }
    }
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      if (text.includes('\0')) throw new Error('Binary text');
    } catch (error) {
      throw new UnprocessableEntityException('This file could not be read as UTF-8 text.', { cause: error });
    }
    if (type === 'application/json') {
      try { JSON.parse(text); } catch { throw new UnprocessableEntityException('This file does not contain valid JSON.'); }
    }
    return { data: Buffer.from(text, 'utf8'), type: 'text/plain; charset=utf-8' };
  } finally {
    stream.destroy();
  }
}
