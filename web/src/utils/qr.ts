type Level = 'M' | 'L';
interface Layout {
  version: number;
  level: Level;
  dataCodewords: number;
  eccPerBlock: number;
  blocks: number;
}
/** ISO/IEC 18004 tables, indexed by version - 1. */
const TOTAL_CODEWORDS = [26, 44, 70, 100, 134, 172, 196, 242, 292, 346];
const ECC_PER_BLOCK: Record<Level, number[]> = {
  L: [7, 10, 15, 20, 26, 18, 20, 24, 30, 18],
  M: [10, 16, 26, 18, 24, 16, 18, 22, 22, 26],
};
const BLOCKS: Record<Level, number[]> = {
  L: [1, 1, 1, 1, 1, 2, 2, 2, 2, 4],
  M: [1, 1, 1, 2, 2, 4, 4, 4, 5, 5],
};
const ALIGNMENT = [
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
];
const FORMAT_LEVEL_BITS: Record<Level, number> = { L: 1, M: 0 };
const MASKS: ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0,
  (_, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

function layouts(): Layout[] {
  return (['M', 'L'] as const).flatMap((level) =>
    TOTAL_CODEWORDS.map((total, i) => ({
      version: i + 1,
      level,
      dataCodewords: total - ECC_PER_BLOCK[level][i] * BLOCKS[level][i],
      eccPerBlock: ECC_PER_BLOCK[level][i],
      blocks: BLOCKS[level][i],
    })),
  );
}
const countBits = (version: number) => (version < 10 ? 8 : 16);

function encodeData(bytes: Uint8Array, layout: Layout): number[] {
  const bits: number[] = [];
  const push = (value: number, length: number) => {
    for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  push(0b0100, 4);
  push(bytes.length, countBits(layout.version));
  for (const byte of bytes) push(byte, 8);
  const capacity = layout.dataCodewords * 8;
  push(0, Math.min(4, capacity - bits.length));
  push(0, (8 - (bits.length % 8)) % 8);
  for (let pad = 0xec; bits.length < capacity; pad ^= 0xec ^ 0x11) push(pad, 8);
  return Array.from({ length: layout.dataCodewords }, (_, i) =>
    bits.slice(i * 8, i * 8 + 8).reduce((value, bit) => (value << 1) | bit, 0),
  );
}

/** Multiplication in GF(2^8) modulo x^8 + x^4 + x^3 + x^2 + 1. */
function multiply(x: number, y: number): number {
  let z = 0;
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z;
}
function generator(degree: number): number[] {
  const coefficients = new Array<number>(degree).fill(0);
  coefficients[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) {
      coefficients[j] = multiply(coefficients[j], root) ^ (coefficients[j + 1] ?? 0);
    }
    root = multiply(root, 2);
  }
  return coefficients;
}
function remainder(data: number[], divisor: number[]): number[] {
  const result = new Array<number>(divisor.length).fill(0);
  for (const byte of data) {
    const factor = byte ^ result[0];
    result.shift();
    result.push(0);
    divisor.forEach((coefficient, i) => {
      result[i] ^= multiply(coefficient, factor);
    });
  }
  return result;
}
/** Splits data into blocks, adds error correction and interleaves the result. */
function codewords(data: number[], { blocks, eccPerBlock, dataCodewords }: Layout): number[] {
  const divisor = generator(eccPerBlock);
  const short = Math.floor(dataCodewords / blocks);
  const longBlocks = dataCodewords % blocks;
  const dataBlocks: number[][] = [];
  let offset = 0;
  for (let i = 0; i < blocks; i++) {
    const length = short + (i >= blocks - longBlocks ? 1 : 0);
    dataBlocks.push(data.slice(offset, offset + length));
    offset += length;
  }
  const eccBlocks = dataBlocks.map((block) => remainder(block, divisor));
  const interleave = (groups: number[][], length: number) =>
    Array.from({ length }, (_, i) =>
      groups.flatMap((group) => (i < group.length ? [group[i]] : [])),
    ).flat();
  return [...interleave(dataBlocks, short + 1), ...interleave(eccBlocks, eccPerBlock)];
}

function bch(value: number, polynomial: number, degree: number): number {
  let rest = value;
  for (let i = 0; i < degree; i++) rest = (rest << 1) ^ ((rest >>> (degree - 1)) * polynomial);
  return (value << degree) | rest;
}

class Grid {
  readonly size: number;
  readonly dark: boolean[][];
  readonly reserved: boolean[][];
  constructor(private readonly layout: Layout) {
    this.size = layout.version * 4 + 17;
    const blank = () => Array.from({ length: this.size }, () => new Array<boolean>(this.size).fill(false));
    this.dark = blank();
    this.reserved = blank();
    this.drawPatterns();
  }
  private set(x: number, y: number, dark: boolean) {
    this.dark[y][x] = dark;
    this.reserved[y][x] = true;
  }
  private drawPatterns() {
    const { size } = this;
    const { version } = this.layout;
    for (let i = 0; i < size; i++) {
      this.set(6, i, i % 2 === 0);
      this.set(i, 6, i % 2 === 0);
    }
    for (const [cx, cy] of [
      [3, 3],
      [size - 4, 3],
      [3, size - 4],
    ]) {
      for (let dy = -4; dy <= 4; dy++) {
        for (let dx = -4; dx <= 4; dx++) {
          const x = cx + dx;
          const y = cy + dy;
          const ring = Math.max(Math.abs(dx), Math.abs(dy));
          if (x >= 0 && x < size && y >= 0 && y < size) this.set(x, y, ring !== 2 && ring !== 4);
        }
      }
    }
    const centers = ALIGNMENT[version - 1];
    const last = centers.length - 1;
    centers.forEach((cx, i) =>
      centers.forEach((cy, j) => {
        if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) return;
        for (let dy = -2; dy <= 2; dy++)
          for (let dx = -2; dx <= 2; dx++)
            this.set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
      }),
    );
    this.drawFormat(0);
    if (version < 7) return;
    const bits = bch(version, 0x1f25, 12);
    for (let i = 0; i < 18; i++) {
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      this.set(a, b, ((bits >>> i) & 1) === 1);
      this.set(b, a, ((bits >>> i) & 1) === 1);
    }
  }
  drawFormat(mask: number) {
    const { size } = this;
    const bits = bch((FORMAT_LEVEL_BITS[this.layout.level] << 3) | mask, 0x537, 10) ^ 0x5412;
    const bit = (i: number) => ((bits >>> i) & 1) === 1;
    for (let i = 0; i <= 5; i++) this.set(8, i, bit(i));
    this.set(8, 7, bit(6));
    this.set(8, 8, bit(7));
    this.set(7, 8, bit(8));
    for (let i = 9; i < 15; i++) this.set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) this.set(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) this.set(8, size - 15 + i, bit(i));
    this.set(8, size - 8, true);
  }
  drawCodewords(data: number[]) {
    const { size } = this;
    let i = 0;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      const upward = ((right + 1) & 2) === 0;
      for (let step = 0; step < size; step++) {
        const y = upward ? size - 1 - step : step;
        for (const x of [right, right - 1]) {
          if (this.reserved[y][x] || i >= data.length * 8) continue;
          this.dark[y][x] = ((data[i >>> 3] >>> (7 - (i & 7))) & 1) === 1;
          i++;
        }
      }
    }
  }
  /** Applying the same mask twice restores the unmasked grid. */
  applyMask(mask: number) {
    for (let y = 0; y < this.size; y++)
      for (let x = 0; x < this.size; x++)
        if (!this.reserved[y][x] && MASKS[mask](x, y)) this.dark[y][x] = !this.dark[y][x];
  }
}

const FINDER_LIKE = [
  [true, false, true, true, true, false, true, false, false, false, false],
  [false, false, false, false, true, false, true, true, true, false, true],
];
/** Penalty rules 1 to 4 of the QR standard. Lower scores are easier to scan. */
export function qrPenalty(matrix: boolean[][]): number {
  const size = matrix.length;
  const columns = matrix.map((_, x) => matrix.map((row) => row[x]));
  let score = 0;
  for (const line of [...matrix, ...columns]) {
    let run = 1;
    for (let i = 1; i <= size; i++) {
      if (i < size && line[i] === line[i - 1]) {
        run++;
        continue;
      }
      if (run >= 5) score += run - 2;
      run = 1;
    }
    for (let i = 0; i + 11 <= size; i++)
      for (const pattern of FINDER_LIKE)
        if (pattern.every((dark, j) => line[i + j] === dark)) score += 40;
  }
  for (let y = 0; y + 1 < size; y++)
    for (let x = 0; x + 1 < size; x++) {
      const color = matrix[y][x];
      if (color === matrix[y][x + 1] && color === matrix[y + 1][x] && color === matrix[y + 1][x + 1])
        score += 3;
    }
  const dark = matrix.flat().filter(Boolean).length;
  score += Math.floor(Math.abs((dark * 100) / (size * size) - 50) / 5) * 10;
  return score;
}

/**
 * Encodes text as a QR symbol of dark (`true`) and light modules, indexed `[row][column]`. Uses the
 * smallest version from 1 to 10 at error correction level M, or level L for the longest texts. Throws
 * a RangeError when the text is empty or above 271 UTF-8 bytes. The caller adds the quiet zone, which
 * is 4 light modules on every side.
 */
export function encodeQrMatrix(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  if (!bytes.length) throw new RangeError('QR text is empty');
  const layout = layouts().find(
    ({ version, dataCodewords }) =>
      4 + countBits(version) + bytes.length * 8 <= dataCodewords * 8,
  );
  if (!layout) throw new RangeError('QR text is too long (' + bytes.length + ' bytes, limit 271)');
  const grid = new Grid(layout);
  grid.drawCodewords(codewords(encodeData(bytes, layout), layout));
  let best = 0;
  let lowest = Infinity;
  MASKS.forEach((_, mask) => {
    grid.applyMask(mask);
    grid.drawFormat(mask);
    const penalty = qrPenalty(grid.dark);
    if (penalty < lowest) {
      lowest = penalty;
      best = mask;
    }
    grid.applyMask(mask);
  });
  grid.applyMask(best);
  grid.drawFormat(best);
  return grid.dark;
}
/** Path data in module units, with one rectangle for each horizontal run of dark modules. */
export function qrToSvgPath(matrix: boolean[][]): string {
  const parts: string[] = [];
  matrix.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      if (!row[x]) continue;
      const start = x;
      while (row[x + 1]) x++;
      const width = x - start + 1;
      parts.push(`M${start} ${y}h${width}v1h-${width}z`);
    }
  });
  return parts.join('');
}
