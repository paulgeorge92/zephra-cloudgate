export const R2_MAX_UPLOAD_BYTES = 300_000_000;
export const R2_MULTIPART_PART_BYTES = 16 * 1024 * 1024;
export const R2_MULTIPART_MAX_BYTES = R2_MULTIPART_PART_BYTES * 10_000;
export const R2_BINARY_CONTENT_TYPE = 'application/octet-stream';
export const R2_OBJECT_CONTENT_TYPE_HEADER = 'x-cloudgate-object-content-type';

export function validR2BucketName(name: string) {
  return /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(name);
}

export function isR2FolderMarker(key: string, size: number) {
  return key.endsWith('/') && size === 0;
}

export function r2ObjectName(key: string, folder = false) {
  const name = (folder ? key.slice(0, -1) : key).split('/').at(-1);
  return name || (folder ? '(Empty folder name)' : key);
}

export function validR2FolderName(name: string) {
  return !!name.trim() && name !== '.' && name !== '..' && !name.includes('/') &&
    !Array.from(name).some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127);
}
