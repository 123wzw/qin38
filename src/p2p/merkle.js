import { sha256, CHUNK_SIZE } from '../utils/hash.js';

export class MerkleTree {
  constructor(leaves = []) {
    this.leaves = leaves;
    this.levels = [];
    if (leaves.length > 0) {
      this.buildTree();
    }
  }

  async buildTree() {
    let currentLevel = [...this.leaves];
    this.levels = [currentLevel];

    while (currentLevel.length > 1) {
      const nextLevel = [];
      for (let i = 0; i < currentLevel.length; i += 2) {
        const left = currentLevel[i];
        const right = i + 1 < currentLevel.length 
          ? currentLevel[i + 1] 
          : currentLevel[i];
        const parentHash = await sha256(left + right);
        nextLevel.push(parentHash);
      }
      this.levels.push(nextLevel);
      currentLevel = nextLevel;
    }
  }

  getRoot() {
    if (this.levels.length === 0) return null;
    return this.levels[this.levels.length - 1][0] || null;
  }

  getProof(index) {
    if (index < 0 || index >= this.leaves.length) {
      throw new Error('Index out of bounds');
    }

    const proof = [];
    let currentIndex = index;

    for (let level = 0; level < this.levels.length - 1; level++) {
      const currentLevel = this.levels[level];
      const isRight = currentIndex % 2 === 1;
      const siblingIndex = isRight ? currentIndex - 1 : currentIndex + 1;

      if (siblingIndex < currentLevel.length) {
        proof.push({
          position: isRight ? 'left' : 'right',
          data: currentLevel[siblingIndex]
        });
      } else {
        proof.push({
          position: isRight ? 'left' : 'right',
          data: currentLevel[currentIndex]
        });
      }

      currentIndex = Math.floor(currentIndex / 2);
    }

    return proof;
  }

  static async verify(root, leaf, proof) {
    let currentHash = leaf;

    for (const step of proof) {
      if (step.position === 'left') {
        currentHash = await sha256(step.data + currentHash);
      } else {
        currentHash = await sha256(currentHash + step.data);
      }
    }

    return currentHash === root;
  }
}

export async function chunkFile(file, onProgress) {
  const chunks = [];
  const chunkHashes = [];
  const totalChunks = Math.ceil(file.size / CHUNK_SIZE);

  for (let i = 0; i < totalChunks; i++) {
    const start = i * CHUNK_SIZE;
    const end = Math.min(start + CHUNK_SIZE, file.size);
    const chunk = file.slice(start, end);
    const arrayBuffer = await chunk.arrayBuffer();
    const hash = await sha256(new Uint8Array(arrayBuffer));
    
    chunks.push({
      index: i,
      hash,
      data: new Uint8Array(arrayBuffer),
      size: end - start
    });
    chunkHashes.push(hash);

    if (onProgress) {
      onProgress((i + 1) / totalChunks);
    }
  }

  return { chunks, chunkHashes, totalChunks, fileSize: file.size, fileName: file.name };
}

export async function buildMerkleTreeFromChunks(chunkHashes) {
  const tree = new MerkleTree(chunkHashes);
  await tree.buildTree();
  return tree;
}

export function reconstructFile(chunks) {
  const sortedChunks = [...chunks].sort((a, b) => a.index - b.index);
  const totalSize = sortedChunks.reduce((sum, c) => sum + c.data.length, 0);
  const result = new Uint8Array(totalSize);
  
  let offset = 0;
  for (const chunk of sortedChunks) {
    result.set(chunk.data, offset);
    offset += chunk.data.length;
  }
  
  return result;
}
