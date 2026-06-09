export async function sha256(data) {
  const buffer = typeof data === 'string' 
    ? new TextEncoder().encode(data) 
    : data;
  const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
  return bufferToHex(hashBuffer);
}

export function bufferToHex(buffer) {
  return Array.from(new Uint8Array(buffer))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

export function hexToBuffer(hex) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    bytes[i / 2] = parseInt(hex.substr(i, 2), 16);
  }
  return bytes;
}

export function xorDistance(aHex, bHex) {
  const a = hexToBuffer(aHex);
  const b = hexToBuffer(bHex);
  const result = new Uint8Array(a.length);
  for (let i = 0; i < a.length; i++) {
    result[i] = a[i] ^ b[i];
  }
  return result;
}

export function compareDistance(aDist, bDist) {
  for (let i = 0; i < aDist.length; i++) {
    if (aDist[i] < bDist[i]) return -1;
    if (aDist[i] > bDist[i]) return 1;
  }
  return 0;
}

export function distanceToBucketIndex(distance) {
  let prefixZeros = 0;
  for (let i = 0; i < distance.length; i++) {
    if (distance[i] === 0) {
      prefixZeros += 8;
    } else {
      let byte = distance[i];
      while ((byte & 0x80) === 0) {
        prefixZeros++;
        byte <<= 1;
      }
      break;
    }
  }
  return 256 - prefixZeros - 1;
}

export function generateNodeId() {
  const array = new Uint8Array(32);
  crypto.getRandomValues(array);
  return bufferToHex(array.buffer);
}

export const CHUNK_SIZE = 256 * 1024;
