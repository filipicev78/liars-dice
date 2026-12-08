export function randomBelow(limit) {
  const bytes = new Uint8Array(1);
  const threshold = 256 - 256 % limit;
  do {
    crypto.getRandomValues(bytes);
  } while (bytes[0] >= threshold);
  return bytes[0] % limit;
}
