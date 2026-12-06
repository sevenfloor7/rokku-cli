import {inflateSync, deflateSync} from "node:zlib";

const SIGNATURE = Buffer.from("89504e470d0a1a0a", "hex");
const CHANNELS = 4;
const CRC_TABLE = Uint32Array.from({length: 256}, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  return value >>> 0;
});
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ byte) & 0xff];
  return (crc ^ 0xffffffff) >>> 0;
}
function paeth(left, up, corner) {
  const prediction = left + up - corner;
  const a = Math.abs(prediction - left), b = Math.abs(prediction - up), c = Math.abs(prediction - corner);
  return a <= b && a <= c ? left : b <= c ? up : corner;
}

export function readPng(bytes) {
  if (!bytes.subarray(0, SIGNATURE.length).equals(SIGNATURE)) throw new Error();
  let width, height, ended = false;
  const idat = [];
  for (let offset = SIGNATURE.length; offset < bytes.length;) {
    if (offset + 12 > bytes.length) throw new Error();
    const length = bytes.readUInt32BE(offset), end = offset + 12 + length;
    if (end > bytes.length) throw new Error();
    const type = bytes.toString("ascii", offset + 4, offset + 8), data = bytes.subarray(offset + 8, end - 4);
    if (crc32(bytes.subarray(offset + 4, end - 4)) !== bytes.readUInt32BE(end - 4)) throw new Error();
    if (type === "IHDR") {
      if (offset !== SIGNATURE.length || length !== 13 || data[8] !== 8 || data[9] !== 6 || data[10] || data[11] || data[12]) throw new Error();
      width = data.readUInt32BE(0); height = data.readUInt32BE(4);
      if (!width || !height) throw new Error();
    } else if (!width) throw new Error();
    else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") { ended = length === 0; break; }
    offset = end;
  }
  if (!ended || !idat.length) throw new Error();
  const stride = width * CHANNELS, size = (stride + 1) * height;
  const rows = inflateSync(Buffer.concat(idat), {maxOutputLength: size});
  if (rows.length !== size) throw new Error();
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = rows[y * (stride + 1)];
    if (filter > 4) throw new Error();
    for (let x = 0; x < stride; x++) {
      const index = y * stride + x;
      const left = x >= CHANNELS ? pixels[index - CHANNELS] : 0;
      const up = y ? pixels[index - stride] : 0;
      const corner = y && x >= CHANNELS ? pixels[index - stride - CHANNELS] : 0;
      const prediction = filter === 0 ? 0 : filter === 1 ? left : filter === 2 ? up : filter === 3 ? Math.floor((left + up) / 2) : paeth(left, up, corner);
      pixels[index] = rows[y * (stride + 1) + x + 1] + prediction;
    }
  }
  return {width, height, pixels};
}

function chunk(type, data) {
  const bytes = Buffer.alloc(data.length + 12);
  bytes.writeUInt32BE(data.length); bytes.write(type, 4); data.copy(bytes, 8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
  return bytes;
}

export function writePng({width, height, pixels}) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width); header.writeUInt32BE(height, 4);
  header[8] = 8; header[9] = 6;
  const stride = width * CHANNELS, rows = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) pixels.copy(rows, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  return Buffer.concat([SIGNATURE, chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}
