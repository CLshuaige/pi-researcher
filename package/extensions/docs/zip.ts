/** Minimal ZIP reader for OOXML (.docx / .xlsx). Node built-ins only, no third-party packages. */
import { inflateRawSync } from 'node:zlib';

interface ZipEntry {
  name: string;
  method: number;
  offset: number;
  compressedSize: number;
  uncompressedSize: number;
}

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;

function findEndOfCentralDirectory(data: Buffer): number {
  const stop = Math.max(0, data.length - 22 - 0xffff);
  for (let i = data.length - 22; i >= stop; i--) {
    if (data.readUInt32LE(i) === EOCD_SIGNATURE) return i;
  }
  return -1;
}

export class ZipArchive {
  private readonly entries = new Map<string, ZipEntry>();

  constructor(private readonly data: Buffer) {
    const eocd = findEndOfCentralDirectory(data);
    if (eocd < 0) throw new Error('不是有效的 OOXML 压缩包（缺少 ZIP 目录结尾标记）');
    const count = data.readUInt16LE(eocd + 10);
    let pointer = data.readUInt32LE(eocd + 16);
    for (let index = 0; index < count; index++) {
      if (pointer + 46 > data.length || data.readUInt32LE(pointer) !== CENTRAL_SIGNATURE) {
        throw new Error('OOXML 压缩包目录损坏');
      }
      const method = data.readUInt16LE(pointer + 10);
      const compressedSize = data.readUInt32LE(pointer + 20);
      const uncompressedSize = data.readUInt32LE(pointer + 24);
      const nameLength = data.readUInt16LE(pointer + 28);
      const extraLength = data.readUInt16LE(pointer + 30);
      const commentLength = data.readUInt16LE(pointer + 32);
      const offset = data.readUInt32LE(pointer + 42);
      const name = data.subarray(pointer + 46, pointer + 46 + nameLength).toString('utf8').replace(/\\/g, '/');
      if (compressedSize === 0xffffffff || offset === 0xffffffff) {
        throw new Error('不支持 ZIP64 格式的文档');
      }
      this.entries.set(name, { name, method, offset, compressedSize, uncompressedSize });
      pointer += 46 + nameLength + extraLength + commentLength;
    }
  }

  names(): string[] {
    return [...this.entries.keys()];
  }

  has(name: string): boolean {
    return this.entries.has(name);
  }

  read(name: string): Buffer {
    const entry = this.entries.get(name);
    if (!entry) throw new Error(`压缩包中缺少 ${name}`);
    const data = this.data;
    if (entry.offset + 30 > data.length || data.readUInt32LE(entry.offset) !== LOCAL_SIGNATURE) {
      throw new Error('OOXML 压缩包本地文件头损坏');
    }
    const nameLength = data.readUInt16LE(entry.offset + 26);
    const extraLength = data.readUInt16LE(entry.offset + 28);
    const start = entry.offset + 30 + nameLength + extraLength;
    const raw = data.subarray(start, start + entry.compressedSize);
    if (entry.method === 0) return Buffer.from(raw);
    if (entry.method === 8) {
      try {
        return inflateRawSync(raw);
      } catch {
        throw new Error(`无法解压 ${name}`);
      }
    }
    throw new Error(`不支持的压缩方式（${entry.method}）：${name}`);
  }

  text(name: string): string {
    return this.read(name).toString('utf8');
  }
}
