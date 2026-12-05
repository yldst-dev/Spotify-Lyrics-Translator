import { crc32, deflateRawSync, inflateRawSync } from "node:zlib";

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const FLAG_DATA_DESCRIPTOR = 0x0008;
const FLAG_UTF8 = 0x0800;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

type ZipEntry = {
  name: string;
  nameBytes: Uint8Array;
  versionMadeBy: number;
  versionNeeded: number;
  flags: number;
  method: number;
  modTime: number;
  modDate: number;
  crc: number;
  compressedSize: number;
  uncompressedSize: number;
  diskStart: number;
  internalAttrs: number;
  externalAttrs: number;
  extra: Uint8Array;
  comment: Uint8Array;
  data: Uint8Array;
};

function findEocd(buf: Uint8Array, view: DataView) {
  const minOffset = Math.max(0, buf.length - 65557);
  for (let offset = buf.length - 22; offset >= minOffset; offset--) {
    if (view.getUint32(offset, true) !== SIG_EOCD) continue;
    const commentLength = view.getUint16(offset + 20, true);
    if (offset + 22 + commentLength === buf.length) return offset;
  }
  throw new Error("invalid zip archive: end of central directory not found");
}

function parseZip(buf: Uint8Array): ZipEntry[] {
  if (buf.length < 22) throw new Error("invalid zip archive: file too small");
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const eocd = findEocd(buf, view);
  const count = view.getUint16(eocd + 10, true);
  const cdSize = view.getUint32(eocd + 12, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new Error("zip64 archives are not supported");
  }
  if (cdOffset + cdSize > eocd) throw new Error("invalid zip archive: central directory out of bounds");

  const entries: ZipEntry[] = [];
  let offset = cdOffset;
  for (let i = 0; i < count; i++) {
    if (offset + 46 > eocd || view.getUint32(offset, true) !== SIG_CENTRAL) {
      throw new Error("invalid zip archive: corrupt central directory");
    }
    const versionMadeBy = view.getUint16(offset + 4, true);
    const versionNeeded = view.getUint16(offset + 6, true);
    const flags = view.getUint16(offset + 8, true);
    const method = view.getUint16(offset + 10, true);
    const modTime = view.getUint16(offset + 12, true);
    const modDate = view.getUint16(offset + 14, true);
    const crc = view.getUint32(offset + 16, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const uncompressedSize = view.getUint32(offset + 24, true);
    const nameLen = view.getUint16(offset + 28, true);
    const extraLen = view.getUint16(offset + 30, true);
    const commentLen = view.getUint16(offset + 32, true);
    const diskStart = view.getUint16(offset + 34, true);
    const internalAttrs = view.getUint16(offset + 36, true);
    const externalAttrs = view.getUint32(offset + 38, true);
    const localOffset = view.getUint32(offset + 42, true);

    const nameStart = offset + 46;
    const extraStart = nameStart + nameLen;
    const commentStart = extraStart + extraLen;
    const nextOffset = commentStart + commentLen;
    if (nextOffset > eocd) throw new Error("invalid zip archive: truncated central directory entry");

    if (localOffset + 30 > buf.length || view.getUint32(localOffset, true) !== SIG_LOCAL) {
      throw new Error("invalid zip archive: corrupt local file header");
    }
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    if (dataStart + compressedSize > buf.length) {
      throw new Error("invalid zip archive: entry data out of bounds");
    }

    const nameBytes = buf.subarray(nameStart, extraStart);
    entries.push({
      name: decoder.decode(nameBytes),
      nameBytes,
      versionMadeBy,
      versionNeeded,
      flags,
      method,
      modTime,
      modDate,
      crc,
      compressedSize,
      uncompressedSize,
      diskStart,
      internalAttrs,
      externalAttrs,
      extra: buf.subarray(extraStart, commentStart),
      comment: buf.subarray(commentStart, nextOffset),
      data: buf.subarray(dataStart, dataStart + compressedSize),
    });
    offset = nextOffset;
  }
  return entries;
}

function makeEntry(name: string, content: Uint8Array | string): ZipEntry {
  const raw = typeof content === "string" ? encoder.encode(content) : content;
  const nameBytes = encoder.encode(name);
  const deflated = deflateRawSync(raw);
  const useDeflate = deflated.length < raw.length;
  const data = useDeflate ? new Uint8Array(deflated.buffer, deflated.byteOffset, deflated.byteLength) : raw;
  return {
    name,
    nameBytes,
    versionMadeBy: 20,
    versionNeeded: 20,
    flags: FLAG_UTF8,
    method: useDeflate ? 8 : 0,
    modTime: 0,
    modDate: 0x0021,
    crc: crc32(raw) >>> 0,
    compressedSize: data.length,
    uncompressedSize: raw.length,
    diskStart: 0,
    internalAttrs: 0,
    externalAttrs: 0,
    extra: new Uint8Array(0),
    comment: new Uint8Array(0),
    data,
  };
}

function serializeZip(entries: ZipEntry[]): Uint8Array {
  let localTotal = 0;
  let cdTotal = 0;
  for (const entry of entries) {
    localTotal += 30 + entry.nameBytes.length + entry.data.length;
    cdTotal += 46 + entry.nameBytes.length + entry.extra.length + entry.comment.length;
  }

  const out = new Uint8Array(localTotal + cdTotal + 22);
  const view = new DataView(out.buffer);
  const offsets: number[] = [];
  let cursor = 0;

  for (const entry of entries) {
    offsets.push(cursor);
    const cleanFlags = entry.flags & ~FLAG_DATA_DESCRIPTOR;
    view.setUint32(cursor, SIG_LOCAL, true);
    view.setUint16(cursor + 4, entry.versionNeeded, true);
    view.setUint16(cursor + 6, cleanFlags, true);
    view.setUint16(cursor + 8, entry.method, true);
    view.setUint16(cursor + 10, entry.modTime, true);
    view.setUint16(cursor + 12, entry.modDate, true);
    view.setUint32(cursor + 14, entry.crc, true);
    view.setUint32(cursor + 18, entry.compressedSize, true);
    view.setUint32(cursor + 22, entry.uncompressedSize, true);
    view.setUint16(cursor + 26, entry.nameBytes.length, true);
    view.setUint16(cursor + 28, 0, true);
    cursor += 30;
    out.set(entry.nameBytes, cursor);
    cursor += entry.nameBytes.length;
    out.set(entry.data, cursor);
    cursor += entry.data.length;
  }

  const cdStart = cursor;
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const cleanFlags = entry.flags & ~FLAG_DATA_DESCRIPTOR;
    view.setUint32(cursor, SIG_CENTRAL, true);
    view.setUint16(cursor + 4, entry.versionMadeBy, true);
    view.setUint16(cursor + 6, entry.versionNeeded, true);
    view.setUint16(cursor + 8, cleanFlags, true);
    view.setUint16(cursor + 10, entry.method, true);
    view.setUint16(cursor + 12, entry.modTime, true);
    view.setUint16(cursor + 14, entry.modDate, true);
    view.setUint32(cursor + 16, entry.crc, true);
    view.setUint32(cursor + 20, entry.compressedSize, true);
    view.setUint32(cursor + 24, entry.uncompressedSize, true);
    view.setUint16(cursor + 28, entry.nameBytes.length, true);
    view.setUint16(cursor + 30, entry.extra.length, true);
    view.setUint16(cursor + 32, entry.comment.length, true);
    view.setUint16(cursor + 34, entry.diskStart, true);
    view.setUint16(cursor + 36, entry.internalAttrs, true);
    view.setUint32(cursor + 38, entry.externalAttrs, true);
    view.setUint32(cursor + 42, offsets[i], true);
    cursor += 46;
    out.set(entry.nameBytes, cursor);
    cursor += entry.nameBytes.length;
    out.set(entry.extra, cursor);
    cursor += entry.extra.length;
    out.set(entry.comment, cursor);
    cursor += entry.comment.length;
  }

  view.setUint32(cursor, SIG_EOCD, true);
  view.setUint16(cursor + 4, 0, true);
  view.setUint16(cursor + 6, 0, true);
  view.setUint16(cursor + 8, entries.length, true);
  view.setUint16(cursor + 10, entries.length, true);
  view.setUint32(cursor + 12, cdTotal, true);
  view.setUint32(cursor + 16, cdStart, true);
  view.setUint16(cursor + 20, 0, true);
  return out;
}

export function readZipEntryText(buf: Uint8Array, name: string): string {
  const entry = parseZip(buf).find((item) => item.name === name);
  if (!entry) throw new Error(`entry not found in zip: ${name}`);
  if (entry.method === 0) return decoder.decode(entry.data);
  if (entry.method === 8) return decoder.decode(inflateRawSync(entry.data));
  throw new Error(`unsupported zip compression method ${entry.method}`);
}

export function updateZipEntries(buf: Uint8Array, updates: Record<string, Uint8Array | string | null>): Uint8Array {
  const remaining = new Map(Object.entries(updates));
  const next: ZipEntry[] = [];
  for (const entry of parseZip(buf)) {
    if (!remaining.has(entry.name)) {
      next.push(entry);
      continue;
    }
    const replacement = remaining.get(entry.name);
    remaining.delete(entry.name);
    if (replacement !== null && replacement !== undefined) next.push(makeEntry(entry.name, replacement));
  }
  for (const [name, content] of remaining) {
    if (content !== null) next.push(makeEntry(name, content));
  }
  return serializeZip(next);
}

export function createZipArchive(files: Record<string, Uint8Array | string>): Uint8Array {
  return serializeZip(Object.entries(files).map(([name, content]) => makeEntry(name, content)));
}
