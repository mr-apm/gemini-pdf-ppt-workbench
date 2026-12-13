// lib/mini-zip.js - Zero-dependency UTF-8 ZIP archive builder (Store method)
(function (global) {
  'use strict';

  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    crcTable[n] = c >>> 0;
  }

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function dosTimeDate(date) {
    const d = date || new Date();
    const dosTime =
      ((d.getHours() & 0x1f) << 11) |
      ((d.getMinutes() & 0x3f) << 5) |
      ((d.getSeconds() >> 1) & 0x1f);
    const dosDate =
      (((Math.max(1980, d.getFullYear()) - 1980) & 0x7f) << 9) |
      (((d.getMonth() + 1) & 0x0f) << 5) |
      (d.getDate() & 0x1f);
    return { dosTime, dosDate };
  }

  class MiniZip {
    constructor() {
      this.files = [];
      this.encoder = new TextEncoder();
    }

    addFile(name, data) {
      let bytes;
      if (typeof data === 'string') {
        bytes = this.encoder.encode(data);
      } else if (data instanceof Uint8Array) {
        bytes = data;
      } else if (data instanceof ArrayBuffer) {
        bytes = new Uint8Array(data);
      } else {
        throw new Error('Unsupported file data type');
      }
      this.files.push({
        nameBytes: this.encoder.encode(name.replace(/\\/g, '/')),
        data: bytes,
        crc: crc32(bytes),
        date: new Date()
      });
    }

    generateBlob() {
      const localParts = [];
      const centralParts = [];
      let offset = 0;

      for (const file of this.files) {
        const { dosTime, dosDate } = dosTimeDate(file.date);
        const nameLen = file.nameBytes.length;
        const dataLen = file.data.length;

        // Local file header (30 bytes + filename)
        const localHeader = new ArrayBuffer(30 + nameLen);
        const lv = new DataView(localHeader);
        lv.setUint32(0, 0x04034b50, true); // signature
        lv.setUint16(4, 20, true);         // version needed
        lv.setUint16(6, 0x0800, true);     // UTF-8 filename flag
        lv.setUint16(8, 0, true);          // compression: store
        lv.setUint16(10, dosTime, true);
        lv.setUint16(12, dosDate, true);
        lv.setUint32(14, file.crc, true);
        lv.setUint32(18, dataLen, true);
        lv.setUint32(22, dataLen, true);
        lv.setUint16(26, nameLen, true);
        lv.setUint16(28, 0, true);         // extra len
        new Uint8Array(localHeader, 30).set(file.nameBytes);

        localParts.push(new Uint8Array(localHeader), file.data);

        // Central directory header (46 bytes + filename)
        const centralHeader = new ArrayBuffer(46 + nameLen);
        const cv = new DataView(centralHeader);
        cv.setUint32(0, 0x02014b50, true); // signature
        cv.setUint16(4, 20, true);         // version made by
        cv.setUint16(6, 20, true);         // version needed
        cv.setUint16(8, 0x0800, true);     // UTF-8 flag
        cv.setUint16(10, 0, true);         // compression: store
        cv.setUint16(12, dosTime, true);
        cv.setUint16(14, dosDate, true);
        cv.setUint32(16, file.crc, true);
        cv.setUint32(20, dataLen, true);
        cv.setUint32(24, dataLen, true);
        cv.setUint16(28, nameLen, true);
        cv.setUint16(30, 0, true);         // extra len
        cv.setUint16(32, 0, true);         // comment len
        cv.setUint16(34, 0, true);         // disk start
        cv.setUint16(36, 0, true);         // internal attr
        cv.setUint32(38, 0, true);         // external attr
        cv.setUint32(42, offset, true);    // local header offset
        new Uint8Array(centralHeader, 46).set(file.nameBytes);

        centralParts.push(new Uint8Array(centralHeader));
        offset += 30 + nameLen + dataLen;
      }

      let centralSize = 0;
      for (const p of centralParts) centralSize += p.length;

      // End of central directory record (22 bytes)
      const eocd = new ArrayBuffer(22);
      const ev = new DataView(eocd);
      ev.setUint32(0, 0x06054b50, true);
      ev.setUint16(4, 0, true);
      ev.setUint16(6, 0, true);
      ev.setUint16(8, this.files.length, true);
      ev.setUint16(10, this.files.length, true);
      ev.setUint32(12, centralSize, true);
      ev.setUint32(16, offset, true);
      ev.setUint16(20, 0, true);

      return new Blob([...localParts, ...centralParts, new Uint8Array(eocd)], {
        type: 'application/zip'
      });
    }
  }

  global.MiniZip = MiniZip;
})(window);
