import { expect, it } from 'vitest';
import { md5Hex } from './md5';

it.each([
  ['', 'd41d8cd98f00b204e9800998ecf8427e'],
  ['a', '0cc175b9c0f1b6a831c399e269772661'],
  ['abc', '900150983cd24fb0d6963f7d28e17f72'],
  ['message digest', 'f96b697d7cb7938d525a2f31aaf161d0'],
  ['abcdefghijklmnopqrstuvwxyz', 'c3fcd3d76192e4007dfb496cca67e13b'],
  [
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789',
    'd174ab98d277d9f5a5611c2c9f419d9f',
  ],
  ['1234567890'.repeat(8), '57edf4a22be3c955ac49da2e2107b67a'],
  ['café', '07117fe4a1ebd544965dc19573183da2'],
  ['日本語🎵', '8cda2e0b03ec9545417a078b492a261d'],
])('computes UTF-8 MD5 for %j', (input, expected) => {
  expect(md5Hex(input)).toBe(expected);
});
