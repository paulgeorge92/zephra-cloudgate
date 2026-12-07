import { isR2FolderMarker, r2ObjectName } from '@shared/r2-objects';
import type { R2Object } from '@shared/types';

type Folder = { kind: 'folder'; key: string; name: string; marker: boolean; entries: BucketEntry[] };
type ObjectEntry = { kind: 'file'; object: R2Object };
export type BucketEntry = Folder | ObjectEntry;

export function bucketFolders(objects: R2Object[]) {
  const root: Folder = { kind: 'folder', key: '', name: 'Root', marker: false, entries: [] };
  const folders = new Map([['', root]]);
  for (const object of objects) {
    const marker = isR2FolderMarker(object.key, object.size);
    const foldersInKey = object.key.split('/').slice(0, -1);
    let folder = root;
    for (const part of foldersInKey) {
      const key = folder.key + part + '/';
      let child = folders.get(key);
      if (!child) {
        child = { kind: 'folder', key, name: r2ObjectName(key, true), marker: false, entries: [] };
        folders.set(key, child);
        folder.entries.push(child);
      }
      folder = child;
    }
    if (marker) folder.marker = true;
    else folder.entries.push({ kind: 'file', object });
  }
  return folders;
}

export function folderBreadcrumbs(prefix: string) {
  let key = '';
  return prefix.split('/').slice(0, -1).map(segment => {
    key += segment + '/';
    return { key, name: r2ObjectName(key, true) };
  });
}

export function currentBucketFolder(folders: ReturnType<typeof bucketFolders>, requested: string) {
  let prefix = requested;
  while (!folders.has(prefix) && prefix) prefix = prefix.slice(0, prefix.slice(0, -1).lastIndexOf('/') + 1);
  return folders.get(prefix)!;
}
