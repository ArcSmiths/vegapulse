export function isPrintableString(value: unknown): value is string {
  if (typeof value !== 'string') {
    return false;
  }
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      return false;
    }
  }
  return true;
}

export function isNonBlankString(value: unknown): value is string {
  return isPrintableString(value) && value.trim().length > 0;
}

export function isHttpUrl(value: unknown): value is string {
  return (
    isNonBlankString(value) &&
    /^https?:\/\/(?:\[[0-9a-f:.]+\]|[^ /?#@:[\]\\]+)(?::\d{1,5})?(?:[/?#][^\\]*)?$/i.test(value)
  );
}

function isIpv4Literal(text: string): boolean {
  const octets = text.split('.');
  return (
    octets.length === 4 &&
    octets.every((octet) => /^(?:0|[1-9]\d{0,2})$/.test(octet) && Number(octet) <= 255)
  );
}

function isIpv6Literal(text: string): boolean {
  const halves = text.split('::');
  if (halves.length > 2) {
    return false;
  }
  const groups = halves.flatMap((half) => (half ? half.split(':') : []));
  const tail = groups[groups.length - 1] ?? '';
  const hasIpv4Tail = isIpv4Literal(tail) && text.endsWith(tail);
  const hexGroups = hasIpv4Tail ? groups.slice(0, -1) : groups;
  const width = hexGroups.length + (hasIpv4Tail ? 2 : 0);
  return (
    hexGroups.every((group) => /^[0-9a-f]{1,4}$/i.test(group)) &&
    (halves.length === 2 ? width < 8 : width === 8)
  );
}

function punycodeDigit(char: string): number {
  return 'abcdefghijklmnopqrstuvwxyz0123456789'.indexOf(char.toLowerCase());
}

function isDecodedHostCodePoint(codePoint: number): boolean {
  return (
    codePoint >= 0xa0 &&
    codePoint <= 0x10ffff &&
    !(codePoint >= 0xd800 && codePoint <= 0xdfff) &&
    String.fromCodePoint(codePoint).trim() !== ''
  );
}

// RFC 3492 section 6.2 decoder for the text after "xn--". Every decoded code point is non-ASCII, and the literal
// ASCII ones are already limited by isHostLabel, so only validity and length are tracked, not positions.
function isValidPunycodeLabel(encoded: string): boolean {
  const maxInt = 0x7fffffff;
  let length = Math.max(encoded.lastIndexOf('-'), 0);
  let pos = length > 0 ? length + 1 : 0;
  if (pos >= encoded.length) {
    return false;
  }

  let codePoint = 128;
  let index = 0;
  let bias = 72;
  while (pos < encoded.length) {
    const previousIndex = index;
    let weight = 1;
    for (let k = 36; ; k += 36) {
      const digit = pos < encoded.length ? punycodeDigit(encoded.charAt(pos)) : -1;
      pos += 1;
      if (digit < 0 || digit > Math.floor((maxInt - index) / weight)) {
        return false;
      }
      index += digit * weight;
      const threshold = Math.min(Math.max(k - bias, 1), 26);
      if (digit < threshold) {
        break;
      }
      if (weight > Math.floor(maxInt / (36 - threshold))) {
        return false;
      }
      weight *= 36 - threshold;
    }

    length += 1;
    let delta = Math.floor((index - previousIndex) / (previousIndex === 0 ? 700 : 2));
    delta += Math.floor(delta / length);
    bias = 0;
    for (; delta > 455; bias += 36) {
      delta = Math.floor(delta / 35);
    }
    bias += Math.floor((36 * delta) / (delta + 38));

    codePoint += Math.floor(index / length);
    if (!isDecodedHostCodePoint(codePoint)) {
      return false;
    }
    index = (index % length) + 1;
  }
  return true;
}

function isHostLabel(label: string): boolean {
  return (
    /^[a-z0-9_-]+$/i.test(label) && (!/^xn--/i.test(label) || isValidPunycodeLabel(label.slice(4)))
  );
}

function isHostName(host: string): boolean {
  const labels = host.replace(/\.$/, '').split('.');
  const endsInNumber = /^(?:\d+|0x[0-9a-f]*)$/i.test(labels[labels.length - 1]);
  return labels.every(isHostLabel) && (!endsInNumber || isIpv4Literal(host));
}

// React Native's URL class does not validate hosts and misreads "@" in paths as credentials, so this
// parses the address directly. Keep in step with isServerUrl in LocalHttpServer.cpp.
export function isServerUrl(value: unknown): value is string {
  if (!isPrintableString(value)) {
    return false;
  }
  const match = /^https?:\/\/(?:\[([^\]/]*)\]|([^:/]*))(?::(\d{1,5}))?(?:\/[^ \\?#]*)?$/.exec(
    value,
  );
  if (!match) {
    return false;
  }
  const [, ipv6, hostName, port] = match;
  const hostIsValid = ipv6 === undefined ? isHostName(hostName) : isIpv6Literal(ipv6);
  return hostIsValid && (port === undefined || (Number(port) > 0 && Number(port) <= 65535));
}

export function utf8Bytes(value: string): number {
  let bytes = 0;
  for (const ch of value) {
    const cp = ch.codePointAt(0)!;
    bytes += cp < 128 ? 1 : cp < 2048 ? 2 : cp < 65536 ? 3 : 4;
  }
  return bytes;
}

function publicIpv6(address: string): boolean {
  const halves = address.split('::');
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves[1] ? halves[1].split(':') : [];
  const groups = [...left, ...Array(8 - left.length - right.length).fill('0'), ...right];
  const [a, b] = groups.map((group) => parseInt(group, 16));
  return (
    a >= 0x2000 &&
    a < 0x4000 &&
    a !== 0x2002 &&
    !(a === 0x2001 && (b < 0x200 || b === 0xdb8)) &&
    !(a === 0x3fff && b < 0x1000)
  );
}

function publicHost(host: string): boolean {
  if (host.startsWith('[')) return publicIpv6(host.slice(1, -1));
  if (isIpv4Literal(host)) {
    const [a, b, c] = host.split('.').map(Number);
    return (
      a > 0 &&
      a !== 10 &&
      a !== 127 &&
      a < 224 &&
      !(a === 100 && b >= 64 && b <= 127) &&
      !(a === 169 && b === 254) &&
      !(a === 172 && b >= 16 && b <= 31) &&
      !(a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99))) &&
      !(a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) &&
      !(a === 203 && b === 0 && c === 113)
    );
  }
  const name = host.toLowerCase().replace(/\.$/, '');
  return name.includes('.') && !/\.(localhost|local|internal|lan|home|arpa|onion)$/.test(name);
}

export function publicMediaUrl(value: unknown): value is string {
  if (
    !isPrintableString(value) ||
    utf8Bytes(value) > 2048 ||
    /[ \\#]/.test(value) ||
    !isServerUrl(value.split('?')[0])
  )
    return false;
  const match = /^https?:\/\/(\[[^\]]+\]|[^:/?]+)/.exec(value);
  return !!match && publicHost(match[1]);
}
