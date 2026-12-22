/**
 * Client-side PKWARE ZIP integrity verification (magic, EOCD, Central Directory, IEEE 802.3 CRC-32)
 * and Base64 binary decoder for proxy-immune extension & skills package downloads.
 */

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function computeClientCrc32Hex(bytes: Uint8Array): string {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, '0');
}

export function verifyZipBytes(
  bytes: Uint8Array,
  expectedSize?: number | null,
  expectedCrc32?: string | null,
): { ok: true; crc32: string } | { ok: false; reason: string } {
  if (bytes.length < 22) {
    return { ok: false, reason: '压缩包长度异常（不足 22 字节）' };
  }
  if (expectedSize && bytes.length !== expectedSize) {
    return { ok: false, reason: `压缩包字节数不匹配（预期 ${expectedSize}，实际 ${bytes.length}）` };
  }
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b || bytes[2] !== 0x03 || bytes[3] !== 0x04) {
    return { ok: false, reason: '文件头不是有效的 ZIP 魔数（PK\\x03\\x04）' };
  }
  const minPos = Math.max(0, bytes.length - 65557);
  let eocdPos = -1;
  for (let i = bytes.length - 22; i >= minPos; i--) {
    if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 0x05 && bytes[i + 3] === 0x06) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos === -1) {
    return { ok: false, reason: '缺少 ZIP 中央目录结束标记（EOCD）' };
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const totalEntries = view.getUint16(eocdPos + 10, true);
  const cdSize = view.getUint32(eocdPos + 12, true);
  const cdOffset = view.getUint32(eocdPos + 16, true);
  if (totalEntries === 0 || cdOffset + cdSize > eocdPos) {
    return { ok: false, reason: 'ZIP 中央目录索引损坏' };
  }
  const actualCrc32 = computeClientCrc32Hex(bytes);
  if (expectedCrc32 && actualCrc32 !== expectedCrc32.toLowerCase()) {
    return { ok: false, reason: `CRC-32 校验失败（预期 ${expectedCrc32}，实际 ${actualCrc32}）` };
  }
  return { ok: true, crc32: actualCrc32 };
}

export function decodeBase64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = window.atob(b64);
  const len = bin.length;
  const out = new Uint8Array(new ArrayBuffer(len));
  for (let i = 0; i < len; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}
