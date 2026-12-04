// 生成背板和色板上用的颗粒纹理（src/web/assets/grain.png）：64×64 灰度 + 透明度，黑白细点随机分布、透明度只取几档，压缩后约 2 KB。
// 用法：node scripts/make-grain.mjs [种子] [透明度系数]
//
// 透明度系数（默认 0.6）直接乘进每个点的透明度，也就是把颗粒的整体浓淡烘进图片：
// base.css 把这张图作为最上层背景直接叠在 body 和 .plate / .plate-soft 的渐变上，不再另开一层伪元素再设 opacity。
// 想让颗粒整体更淡或更浓，改这个系数重新生成即可，不用改 CSS。
import { deflateSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';

const SIZE = 64;
let seed = Number(process.argv[2] ?? 20261204) >>> 0;
// xorshift32 的种子不能是 0（会一直输出 0，生成一张全透明的图）
if (seed === 0) throw new Error(`种子要是非 0 的整数，收到：${process.argv[2]}`);
const OPACITY = Number(process.argv[3] ?? 0.6);
if (!(OPACITY > 0 && OPACITY <= 1)) throw new Error(`透明度系数要在 (0, 1] 之间，收到：${process.argv[3]}`);
const rand = () => {
  // xorshift32：固定种子，每次生成的文件相同
  seed ^= seed << 13; seed >>>= 0;
  seed ^= seed >>> 17;
  seed ^= seed << 5; seed >>>= 0;
  return seed / 4294967296;
};

// 每个点的透明度（0–255）从这几档里随机取，再乘透明度系数
const ALPHAS = [0, 0, 14, 22, 30, 40];
const raw = Buffer.alloc(SIZE * (1 + SIZE * 2));
for (let y = 0; y < SIZE; y++) {
  const row = y * (1 + SIZE * 2);
  raw[row] = 0; // 过滤类型：无
  for (let x = 0; x < SIZE; x++) {
    const i = row + 1 + x * 2;
    raw[i] = rand() < 0.62 ? 0 : 255;
    raw[i + 1] = Math.round(ALPHAS[Math.floor(rand() * ALPHAS.length)] * OPACITY);
  }
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
};

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(SIZE, 0);
ihdr.writeUInt32BE(SIZE, 4);
ihdr[8] = 8; // 位深
ihdr[9] = 4; // 灰度 + 透明度
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);
const out = new URL('../src/web/assets/grain.png', import.meta.url);
writeFileSync(out, png);
console.log(`已写入 ${out.pathname}（${png.length} 字节）`);
