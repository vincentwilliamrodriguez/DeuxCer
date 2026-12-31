/**
 * Browser-native gzip / gunzip helpers using Web Streams API
 * (`CompressionStream` / `DecompressionStream`) plus SQLite 3 header validation.
 */

const SQLITE_HEADER_PREFIX = new TextEncoder().encode("SQLite format 3\0");

export function isGzipBytes(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

export function isSqliteHeader(bytes: Uint8Array): boolean {
  if (bytes.byteLength < SQLITE_HEADER_PREFIX.length) return false;
  for (let i = 0; i < SQLITE_HEADER_PREFIX.length; i += 1) {
    if (bytes[i] !== SQLITE_HEADER_PREFIX[i]) return false;
  }
  return true;
}

function toArrayBufferCopy(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

async function readStreamToUint8Array(
  stream: ReadableStream<Uint8Array>,
): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value && value.byteLength > 0) {
      chunks.push(value);
      total += value.byteLength;
    }
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export async function gzipBytes(raw: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream("gzip");
  const writer = cs.writable.getWriter();
  const writePromise = writer
    .write(new Uint8Array(toArrayBufferCopy(raw)))
    .then(() => writer.close());
  const readPromise = readStreamToUint8Array(cs.readable);
  const [compressed] = await Promise.all([readPromise, writePromise]);
  return compressed;
}

export async function gunzipBytes(gz: Uint8Array): Promise<Uint8Array> {
  const ds = new DecompressionStream("gzip");
  const writer = ds.writable.getWriter();
  const writePromise = writer
    .write(new Uint8Array(toArrayBufferCopy(gz)))
    .then(() => writer.close());
  const readPromise = readStreamToUint8Array(ds.readable);
  const [decompressed] = await Promise.all([readPromise, writePromise]);
  return decompressed;
}
