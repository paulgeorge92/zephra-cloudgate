import { isAxiosError } from 'axios';
import { R2_MAX_UPLOAD_BYTES, R2_MULTIPART_MAX_BYTES, R2_MULTIPART_PART_BYTES } from '@shared/r2-objects';
import { cancelR2Multipart, completeR2Multipart, createR2Object, startR2Multipart, uploadR2Part } from '@/lib/api';
import { requireActionSuccess } from '@/lib/toast';

export async function transferBucketFile(bucket: string, key: string, file: File, multipart: boolean, signal: AbortSignal,
  onBytes: (loaded: number) => void) {
  if (file.size <= R2_MAX_UPLOAD_BYTES) return createR2Object(bucket, key, file, signal, onBytes);
  if (!multipart) throw new Error('Files over 300 MB require R2 S3 credentials on the server.');
  if (file.size > R2_MULTIPART_MAX_BYTES) throw new Error('This file would exceed 10,000 upload parts.');
  signal.throwIfAborted();
  const { data } = await startR2Multipart(bucket, key, file);
  requireActionSuccess(data, 'CloudGate could not start the upload.');
  const session = data.result;
  if (!session?.id) throw new Error('CloudGate could not verify the upload session.');
  let complete = false;
  try {
    if (session.partSize !== R2_MULTIPART_PART_BYTES) throw new Error('CloudGate could not verify the upload part size.');
    for (let offset = 0, part = 1; offset < file.size; offset += session.partSize, part++) {
      const bytes = file.slice(offset, offset + session.partSize);
      for (let attempt = 0; ; attempt++) {
        signal.throwIfAborted();
        try {
          const { data } = await uploadR2Part(bucket, session.id, part, bytes, signal, loaded => onBytes(offset + Math.min(loaded, bytes.size)));
          requireActionSuccess(data, 'CloudGate could not upload this part.');
          break;
        } catch (error) {
          const status = isAxiosError(error) ? error.response?.status : undefined;
          if (attempt || signal.aborted || !isAxiosError(error) || (status !== undefined && ![408, 429, 502, 503, 504].includes(status))) throw error;
          onBytes(offset);
        }
      }
    }
    onBytes(file.size);
    const response = await completeR2Multipart(bucket, session.id, signal);
    requireActionSuccess(response.data, 'CloudGate could not complete the upload.');
    complete = response.data.result?.key === key;
    return response;
  } finally {
    // The server also expires unfinished sessions and retries failed aborts.
    if (!complete) await cancelR2Multipart(bucket, session.id).catch(() => undefined);
  }
}
