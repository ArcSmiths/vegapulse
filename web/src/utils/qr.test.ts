import { describe, expect, it } from 'vitest';
import { encodeQrMatrix, qrPenalty, qrToSvgPath } from './qr';

const MASKS = [
  (x: number, y: number) => (x + y) % 2 === 0,
  (_x: number, y: number) => y % 2 === 0,
  (x: number) => x % 3 === 0,
  (x: number, y: number) => (x + y) % 3 === 0,
  (x: number, y: number) => ((y >> 1) + Math.floor(x / 3)) % 2 === 0,
  (x: number, y: number) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x: number, y: number) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x: number, y: number) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];
/** ISO/IEC 18004 table C.1, as 15-bit values with the most significant bit first. */
const FORMATS: Record<string, number[]> = {
  L: [0x77c4, 0x72f3, 0x7daa, 0x789d, 0x662f, 0x6318, 0x6c41, 0x6976],
  M: [0x5412, 0x5125, 0x5e7c, 0x5b4b, 0x45f9, 0x40ce, 0x4f97, 0x4aa0],
};
const VERSION_7_TO_10 = [0x07c94, 0x085bc, 0x09a99, 0x0a4d3];
const CENTERS = [[], [18], [22], [26], [30], [34], [22, 38], [24, 42], [26, 46], [28, 50]];
/** [error correction codewords in each block, data codewords of each block] */
const BLOCKS: Record<string, [number, number[]][]> = {
  M: [
    [10, [16]],
    [16, [28]],
    [26, [44]],
    [18, [32, 32]],
    [24, [43, 43]],
    [16, [27, 27, 27, 27]],
    [18, [31, 31, 31, 31]],
    [22, [38, 38, 39, 39]],
    [22, [36, 36, 36, 37, 37]],
    [26, [43, 43, 43, 43, 44]],
  ],
  L: [
    [7, [19]],
    [10, [34]],
    [15, [55]],
    [20, [80]],
    [26, [108]],
    [18, [68, 68]],
    [20, [78, 78]],
    [24, [97, 97]],
    [30, [116, 116]],
    [18, [68, 68, 69, 69]],
  ],
};

const EXP: number[] = [];
const LOG: number[] = [];
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = x;
  LOG[x] = i;
  x = x & 0x80 ? (x << 1) ^ 0x11d : x << 1;
}
/** Evaluates a codeword block at a power of alpha. Every result is zero for an intact block. */
function syndrome(block: number[], power: number) {
  return block.reduce(
    (sum, byte) => (sum ? EXP[(LOG[sum] + power) % 255] : 0) ^ byte,
    0,
  );
}

function readFormat(m: boolean[][]) {
  const n = m.length;
  const first = [
    ...[0, 1, 2, 3, 4, 5, 7, 8].map((x) => m[8][x]),
    ...[7, 5, 4, 3, 2, 1, 0].map((y) => m[y][8]),
  ];
  const second = [
    ...[1, 2, 3, 4, 5, 6, 7].map((i) => m[n - i][8]),
    ...[8, 7, 6, 5, 4, 3, 2, 1].map((i) => m[8][n - i]),
  ];
  const value = (bits: boolean[]) => bits.reduce((v, bit) => (v << 1) | Number(bit), 0);
  expect(value(first)).toBe(value(second));
  for (const level of ['L', 'M']) {
    const mask = FORMATS[level].indexOf(value(first));
    if (mask >= 0) return { level, mask };
  }
  throw new Error('Unknown format bits ' + value(first).toString(16));
}
function isFunctionModule(x: number, y: number, n: number, version: number) {
  if (x === 6 || y === 6) return true;
  if ((x < 9 && y < 9) || (x >= n - 8 && y < 9) || (x < 9 && y >= n - 8)) return true;
  if (version >= 7 && ((x >= n - 11 && y < 6) || (y >= n - 11 && x < 6))) return true;
  const all = version > 1 ? [6, ...CENTERS[version - 1]] : [];
  const last = all[all.length - 1];
  return all.some((cx) =>
    all.some(
      (cy) =>
        !(cx === 6 && (cy === 6 || cy === last)) &&
        !(cx === last && cy === 6) &&
        Math.abs(cx - x) <= 2 &&
        Math.abs(cy - y) <= 2,
    ),
  );
}
/** Independent reader: checks the error correction of every block and returns the text. */
function decode(m: boolean[][]) {
  const n = m.length;
  const version = (n - 17) / 4;
  const { level, mask } = readFormat(m);
  const bits: number[] = [];
  let upward = true;
  for (let right = n - 1; right > 0; right -= 2) {
    if (right === 6) right--;
    for (let i = 0; i < n; i++) {
      const y = upward ? n - 1 - i : i;
      for (const x of [right, right - 1])
        if (!isFunctionModule(x, y, n, version)) bits.push(Number(m[y][x] !== MASKS[mask](x, y)));
    }
    upward = !upward;
  }
  const stream = Array.from({ length: bits.length >> 3 }, (_, i) =>
    parseInt(bits.slice(i * 8, i * 8 + 8).join(''), 2),
  );
  const [ecc, lengths] = BLOCKS[level][version - 1];
  const blocks: number[][] = lengths.map(() => []);
  let at = 0;
  for (let i = 0; i < Math.max(...lengths); i++)
    lengths.forEach((length, b) => {
      if (i < length) blocks[b].push(stream[at++]);
    });
  for (let i = 0; i < ecc; i++) blocks.forEach((block) => block.push(stream[at++]));
  expect(at).toBe(stream.length);
  for (const block of blocks)
    for (let power = 0; power < ecc; power++) expect(syndrome(block, power)).toBe(0);
  const data = blocks
    .flatMap((block, b) => block.slice(0, lengths[b]))
    .map((byte) => byte.toString(2).padStart(8, '0'))
    .join('');
  expect(data.slice(0, 4)).toBe('0100');
  const start = version < 10 ? 12 : 20;
  const count = parseInt(data.slice(4, start), 2);
  const bytes = Uint8Array.from({ length: count }, (_, i) =>
    parseInt(data.slice(start + i * 8, start + i * 8 + 8), 2),
  );
  return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), version, level, mask };
}
const FINDER = ['#######', '#.....#', '#.###.#', '#.###.#', '#.###.#', '#.....#', '#######'];
const crop = (m: boolean[][], x: number, y: number, size: number) =>
  m.slice(y, y + size).map((row) =>
    row.slice(x, x + size).map((dark) => (dark ? '#' : '.')).join(''),
  );

describe('encodeQrMatrix', () => {
  it.each([
    ['http://192.168.1.50:18889', 2],
    ['https://plex.tv/link', 2],
    ['https://plex.tv/link?code=ABCD', 3],
    ['A', 1],
    ['Café ✓ 日本 🎵', 2],
  ])('encodes %s in version %i', (text, version) => {
    const matrix = encodeQrMatrix(text);
    expect(matrix).toHaveLength(version * 4 + 17);
    expect(matrix.every((row) => row.length === matrix.length)).toBe(true);
    expect(decode(matrix)).toMatchObject({ text, version, level: 'M' });
  });
  it('fills every version to its published capacity and moves up at the next byte', () => {
    const capacityM = [14, 26, 42, 62, 84, 106, 122, 152, 180, 213];
    capacityM.forEach((bytes, i) => {
      const text = 'https://a.b/'.padEnd(bytes, 'x7Q-');
      expect(decode(encodeQrMatrix(text))).toMatchObject({ text, version: i + 1, level: 'M' });
      const next = decode(encodeQrMatrix(text + 'z'));
      expect(next).toMatchObject(
        i < 9 ? { text: text + 'z', version: i + 2, level: 'M' } : { level: 'L', version: 9 },
      );
    });
  });
  it('switches to level L for the longest addresses and rejects anything larger', () => {
    for (const length of [214, 230, 231, 271]) {
      const text = 'https://example.org/'.padEnd(length, 'path/');
      expect(decode(encodeQrMatrix(text))).toMatchObject({
        text,
        level: 'L',
        version: length <= 230 ? 9 : 10,
      });
    }
    expect(() => encodeQrMatrix('x'.repeat(272))).toThrow(RangeError);
    expect(() => encodeQrMatrix('é'.repeat(136))).toThrow(/272 bytes/);
    expect(() => encodeQrMatrix('')).toThrow(RangeError);
  });
  it('draws finder, separator, timing, alignment and dark modules', () => {
    for (const length of [10, 40, 110, 213]) {
      const m = encodeQrMatrix('u'.repeat(length));
      const n = m.length;
      for (const [x, y] of [
        [0, 0],
        [n - 7, 0],
        [0, n - 7],
      ])
        expect(crop(m, x, y, 7)).toEqual(FINDER);
      for (let i = 0; i < 8; i++) {
        expect([m[7][i], m[i][7], m[7][n - 1 - i], m[n - 1 - i][7]]).not.toContain(true);
        expect([m[n - 8][i], m[i][n - 8]]).not.toContain(true);
      }
      for (let i = 8; i < n - 8; i++) {
        expect(m[6][i]).toBe(i % 2 === 0);
        expect(m[i][6]).toBe(i % 2 === 0);
      }
      expect(m[n - 8][8]).toBe(true);
      const last = CENTERS[(n - 17) / 4 - 1].at(-1);
      if (last)
        expect(crop(m, last - 2, last - 2, 5)).toEqual(['#####', '#...#', '#.#.#', '#...#', '#####']);
    }
  });
  it('writes both copies of the published version information from version 7', () => {
    [110, 140, 170, 200].forEach((length, i) => {
      const m = encodeQrMatrix('v'.repeat(length));
      const n = m.length;
      expect((n - 17) / 4).toBe(7 + i);
      let upper = 0;
      let lower = 0;
      for (let bit = 17; bit >= 0; bit--) {
        const a = n - 11 + (bit % 3);
        const b = Math.floor(bit / 3);
        upper = (upper << 1) | Number(m[b][a]);
        lower = (lower << 1) | Number(m[a][b]);
      }
      expect([upper, lower]).toEqual([VERSION_7_TO_10[i], VERSION_7_TO_10[i]]);
    });
  });
  it('selects the mask with the lowest penalty', () => {
    const matrix = encodeQrMatrix('http://192.168.1.50:18889');
    const n = matrix.length;
    const { mask, level, version } = decode(matrix);
    const score = (candidate: number) => {
      const m = matrix.map((row, y) =>
        row.map((dark, x) =>
          isFunctionModule(x, y, n, version)
            ? dark
            : (dark !== MASKS[mask](x, y)) !== MASKS[candidate](x, y),
        ),
      );
      const format = FORMATS[level][candidate];
      const bit = (i: number) => ((format >> i) & 1) === 1;
      [0, 1, 2, 3, 4, 5, 7, 8].forEach((y, i) => (m[y][8] = bit(i)));
      [7, 5, 4, 3, 2, 1, 0].forEach((x, i) => (m[8][x] = bit(8 + i)));
      for (let i = 0; i < 8; i++) m[8][n - 1 - i] = bit(i);
      for (let i = 0; i < 7; i++) m[n - 7 + i][8] = bit(8 + i);
      return qrPenalty(m);
    };
    const scores = MASKS.map((_, candidate) => score(candidate));
    expect(scores[mask]).toBe(qrPenalty(matrix));
    expect(scores[mask]).toBe(Math.min(...scores));
  });
});

describe('qrToSvgPath', () => {
  it('merges horizontal runs into rectangles', () => {
    expect(
      qrToSvgPath([
        [true, true, false],
        [false, false, false],
        [true, false, true],
      ]),
    ).toBe('M0 0h2v1h-2zM0 2h1v1h-1zM2 2h1v1h-1z');
    expect(qrToSvgPath([])).toBe('');
  });
  it('covers exactly the dark modules of a symbol', () => {
    const matrix = encodeQrMatrix('https://plex.tv/link');
    const drawn = matrix.map((row) => row.map(() => false));
    for (const [, x, y, width] of qrToSvgPath(matrix).matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/g))
      for (let i = 0; i < Number(width); i++) drawn[Number(y)][Number(x) + i] = true;
    expect(drawn).toEqual(matrix);
  });
});
