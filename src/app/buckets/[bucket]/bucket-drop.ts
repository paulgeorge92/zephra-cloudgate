export type BucketUploadItem = { path: string; file?: File };
export type BucketUploadSelection = { items: BucketUploadItem[]; error?: string };

export function pickedBucketFiles(files: FileList): BucketUploadItem[] {
  return Array.from(files, file => ({ path: file.webkitRelativePath || file.name, file }));
}

async function readEntry(entry: FileSystemEntry, path: string, items: BucketUploadItem[]): Promise<void> {
  if (entry.isFile) {
    const fileEntry = entry as FileSystemFileEntry;
    const file = await new Promise<File>((resolve, reject) => fileEntry.file(resolve, reject));
    items.push({ path, file });
  } else if (entry.isDirectory) {
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    let hasChildren = false;
    for (;;) {
      const entries = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
      if (!entries.length) break;
      hasChildren = true;
      for (const child of entries) await readEntry(child, `${path}/${child.name}`, items);
    }
    if (!hasChildren) items.push({ path: path + '/' });
  }
}

export async function scanBucketDrop(transfer: DataTransfer): Promise<BucketUploadSelection> {
  // Drag data is only readable synchronously during the drop. Capture every top-level handle before awaiting.
  const dropped = Array.from(transfer.items).filter(item => item.kind === 'file').map(item => ({
    entry: item.webkitGetAsEntry?.(), file: item.getAsFile(),
  }));
  if (!dropped.length) {
    const items = pickedBucketFiles(transfer.files);
    return items.length ? { items } : { items, error: 'The browser could not read the dropped items.' };
  }
  const items: BucketUploadItem[] = [];
  let error: string | undefined;
  for (const { entry, file } of dropped) {
    try {
      if (entry) await readEntry(entry, entry.name, items);
      else if (file) items.push({ path: file.webkitRelativePath || file.name, file });
      else throw new Error('Unreadable drop');
    } catch {
      error = 'The browser could not read some dropped items. Try choosing them from your device.';
    }
  }
  return { items, error };
}

export function isBucketFileDrop(transfer: DataTransfer) {
  return Array.from(transfer.types).includes('Files');
}
