import { BadRequestException, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import express from 'express';
import sharp from 'sharp';
import { isLegacyLogoFilename, isServerLogoFilename, serverLogoFilename } from '../shared/server-branding';

const logger = new Logger('ServerLogo');
const maxInputPixels = 16_777_216;

export function createServerLogoStorage() {
  const legacyDirectory = resolve('uploads');
  const directory = resolve(process.env.UPLOADS_DIR || legacyDirectory);
  const hasSeparateLegacyDirectory = directory !== legacyDirectory;

  async function remove(url?: string) {
    const filename = serverLogoFilename(url);
    if (!filename) return;
    const directories = hasSeparateLegacyDirectory && isLegacyLogoFilename(filename)
      ? [directory, legacyDirectory] : [directory];
    await Promise.all(directories.map(async (dir) => {
      try {
        await unlink(join(dir, filename));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          logger.warn(`Could not remove server logo ${filename}: ${(error as NodeJS.ErrnoException).code || 'file error'}`);
        }
      }
    }));
  }

  return {
    async write(buffer: Buffer) {
      const bytes = await encodeLogo(buffer);
      const filename = `logo-${randomUUID()}.webp`;
      const url = `/uploads/${filename}`;
      await mkdir(directory, { recursive: true });
      try {
        await writeFile(join(directory, filename), bytes, { flag: 'wx' });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') await remove(url);
        throw error;
      }
      return url;
    },
    remove,
    router() {
      const router = express.Router();
      router.use((req, res, next) => {
        if (!isServerLogoFilename(req.path.slice(1))) {
          res.sendStatus(404);
          return;
        }
        res.set('X-Content-Type-Options', 'nosniff');
        res.set('Content-Security-Policy', "default-src 'none'; sandbox");
        next();
      });
      const options = { index: false as const, redirect: false };
      router.use(express.static(directory, options));
      if (hasSeparateLegacyDirectory) {
        const legacy = express.static(legacyDirectory, options);
        router.use((req, res, next) => {
          if (isLegacyLogoFilename(req.path.slice(1))) legacy(req, res, next);
          else next();
        });
      }
      router.use((_req, res) => { res.sendStatus(404); });
      return router;
    },
  };
}

async function encodeLogo(buffer: Buffer) {
  const png = buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const jpeg = buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  const webp = buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP';
  if (!(png || jpeg || webp)) throw new BadRequestException('Choose a PNG, JPEG, or WebP image.');

  try {
    return await sharp(buffer, { limitInputPixels: maxInputPixels, failOn: 'warning' })
      .rotate()
      .resize({ width: 512, height: 512, fit: 'inside', withoutEnlargement: true })
      .webp()
      .toBuffer();
  } catch {
    throw new BadRequestException('The image could not be read or exceeds 16 megapixels.');
  }
}
