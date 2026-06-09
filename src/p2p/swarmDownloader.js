import { EventEmitter } from '../utils/eventEmitter.js';
import { sha256 } from '../utils/hash.js';
import { reconstructFile, MerkleTree } from './merkle.js';

const MAX_PARALLEL_DOWNLOADS = 5;
const MAX_RETRIES_PER_CHUNK = 5;

export class SwarmDownloader extends EventEmitter {
  constructor(node, fileInfo) {
    super();
    this.node = node;
    this.rootHash = fileInfo.rootHash;
    this.chunkHashes = fileInfo.chunkHashes || [];
    this.chunkCount = fileInfo.chunkCount || 0;
    this.fileName = fileInfo.fileName || fileInfo.rootHash.slice(0, 16);
    this.fileSize = fileInfo.fileSize || 0;
    
    this.chunks = new Map();
    this.peerChunks = new Map();
    this.downloadingChunks = new Set();
    this.chunkRetryCount = new Map();
    this.failedPeers = new Map();
    this.permanentlyFailed = new Set();
    
    this.peers = [];
    this.activeDownloads = 0;
    this.isRunning = false;
    this.ready = !!(fileInfo.chunkHashes && fileInfo.chunkHashes.length > 0);
    
    this.stats = {
      totalChunks: this.chunkCount,
      downloadedChunks: 0,
      failedChunks: 0,
      startTime: null,
      endTime: null
    };
  }

  static async fromRootHash(node, rootHash) {
    const localFile = await node.chunkStore.getFile(rootHash);
    if (localFile && localFile.chunkHashes && localFile.chunkHashes.length > 0) {
      return new SwarmDownloader(node, localFile);
    }

    const downloader = new SwarmDownloader(node, {
      rootHash,
      chunkHashes: [],
      chunkCount: 0,
      fileName: rootHash.slice(0, 16) + '...'
    });
    downloader.ready = false;
    return downloader;
  }

  async start() {
    if (this.isRunning) return;
    this.isRunning = true;
    this.stats.startTime = Date.now();

    this.peers = await this.node.findFilePeers(this.rootHash);
    this.peers = this.peers.filter(p => p !== this.node.nodeId);

    if (this.peers.length === 0) {
      this.emit('error', new Error('No peers found for this file'));
      this.isRunning = false;
      return false;
    }

    if (!this.ready) {
      const gotInfo = await this._fetchFileInfo();
      if (!gotInfo) {
        this.emit('error', new Error('Failed to get file info from peers'));
        this.isRunning = false;
        return false;
      }
    }

    await this._checkLocalChunks();

    this._scheduleDownloads();
    
    return true;
  }

  async _fetchFileInfo() {
    for (const peer of this.peers) {
      try {
        const info = await this.node.getFileInfoFromPeer(peer, this.rootHash);
        if (info && info.chunkHashes && info.chunkHashes.length > 0) {
          this.chunkHashes = info.chunkHashes;
          this.chunkCount = info.chunkCount;
          this.fileName = info.fileName || this.fileName;
          this.fileSize = info.fileSize || this.fileSize;
          this.stats.totalChunks = this.chunkCount;
          this.ready = true;
          return true;
        }
      } catch (e) {
      }
    }
    return false;
  }

  async _checkLocalChunks() {
    for (let i = 0; i < this.chunkHashes.length; i++) {
      const hash = this.chunkHashes[i];
      const localData = await this.node.chunkStore.getChunk(hash);
      if (localData) {
        this.chunks.set(i, { index: i, hash, data: localData });
        this.stats.downloadedChunks++;
      }
    }
    this._emitProgress();
  }

  _scheduleDownloads() {
    if (!this.isRunning) return;

    while (this.activeDownloads < MAX_PARALLEL_DOWNLOADS && this._hasMoreChunks()) {
      const nextChunk = this._findNextChunk();
      if (nextChunk !== null) {
        this._downloadChunk(nextChunk);
      } else {
        break;
      }
    }

    const totalDone = this.stats.downloadedChunks + this.permanentlyFailed.size;
    if (totalDone >= this.chunkCount && this.activeDownloads === 0) {
      if (this.permanentlyFailed.size > 0) {
        this.emit('error', new Error(
          `Download failed: ${this.permanentlyFailed.size} chunks could not be downloaded`
        ));
        this.isRunning = false;
      } else {
        this._finishDownload();
      }
    }
  }

  _hasMoreChunks() {
    const totalDone = this.stats.downloadedChunks + this.permanentlyFailed.size;
    return totalDone + this.activeDownloads < this.chunkCount;
  }

  _findNextChunk() {
    const rarestFirst = this._getRarestFirst();
    
    for (const chunkIndex of rarestFirst) {
      if (!this.chunks.has(chunkIndex) 
          && !this.downloadingChunks.has(chunkIndex)
          && !this.permanentlyFailed.has(chunkIndex)) {
        return chunkIndex;
      }
    }
    return null;
  }

  _getRarestFirst() {
    const chunkAvailability = new Map();
    
    for (let i = 0; i < this.chunkCount; i++) {
      if (!this.chunks.has(i) 
          && !this.downloadingChunks.has(i)
          && !this.permanentlyFailed.has(i)) {
        let count = 0;
        for (const peer of this.peers) {
          const peerHas = this.peerChunks.get(peer);
          if (peerHas && peerHas.has(i)) {
            count++;
          }
        }
        chunkAvailability.set(i, count);
      }
    }

    return Array.from(chunkAvailability.entries())
      .sort((a, b) => a[1] - b[1])
      .map(([index]) => index);
  }

  _selectPeerForChunk(chunkIndex) {
    const failedForChunk = this.failedPeers.get(chunkIndex) || new Set();
    
    const availablePeers = this.peers.filter(peer => {
      if (failedForChunk.has(peer)) return false;
      const peerHas = this.peerChunks.get(peer);
      return peerHas && peerHas.has(chunkIndex);
    });

    if (availablePeers.length > 0) {
      return availablePeers[Math.floor(Math.random() * availablePeers.length)];
    }

    const allPeers = this.peers.filter(p => !failedForChunk.has(p));
    if (allPeers.length > 0) {
      return allPeers[Math.floor(Math.random() * allPeers.length)];
    }

    if (this.peers.length > 0) {
      failedForChunk.clear();
      return this.peers[Math.floor(Math.random() * this.peers.length)];
    }

    return null;
  }

  async _downloadChunk(chunkIndex) {
    const peer = this._selectPeerForChunk(chunkIndex);
    if (!peer) {
      this._markChunkFailed(chunkIndex);
      return;
    }

    this.downloadingChunks.add(chunkIndex);
    this.activeDownloads++;

    try {
      const chunkHash = this.chunkHashes[chunkIndex];
      const data = await this.node.getChunkFromPeer(peer, chunkHash);

      if (data) {
        const computedHash = await sha256(data);
        if (computedHash === chunkHash) {
          this.chunks.set(chunkIndex, { index: chunkIndex, hash: chunkHash, data });
          this.stats.downloadedChunks++;
          this.chunkRetryCount.delete(chunkIndex);
          this.failedPeers.delete(chunkIndex);
          
          await this.node.chunkStore.putChunk(chunkHash, data);
          
          if (!this.peerChunks.has(peer)) {
            this.peerChunks.set(peer, new Set());
          }
          this.peerChunks.get(peer).add(chunkIndex);
          
          this._emitProgress();
        } else {
          this._handleChunkFailure(chunkIndex, peer);
        }
      } else {
        this._handleChunkFailure(chunkIndex, peer);
      }
    } catch (e) {
      this._handleChunkFailure(chunkIndex, peer);
    }

    this.downloadingChunks.delete(chunkIndex);
    this.activeDownloads--;

    if (this.isRunning) {
      this._scheduleDownloads();
    }
  }

  _handleChunkFailure(chunkIndex, peerId) {
    if (!this.failedPeers.has(chunkIndex)) {
      this.failedPeers.set(chunkIndex, new Set());
    }
    this.failedPeers.get(chunkIndex).add(peerId);

    const retries = (this.chunkRetryCount.get(chunkIndex) || 0) + 1;
    this.chunkRetryCount.set(chunkIndex, retries);

    if (retries >= MAX_RETRIES_PER_CHUNK) {
      this._markChunkFailed(chunkIndex);
    }
  }

  _markChunkFailed(chunkIndex) {
    if (this.permanentlyFailed.has(chunkIndex)) return;
    this.permanentlyFailed.add(chunkIndex);
    this.stats.failedChunks = this.permanentlyFailed.size;
  }

  async _finishDownload() {
    this.stats.endTime = Date.now();
    this.isRunning = false;

    const allChunks = Array.from(this.chunks.values());
    
    const sortedHashes = allChunks
      .sort((a, b) => a.index - b.index)
      .map(c => c.hash);

    const valid = await this._verifyMerkleRoot(sortedHashes);
    
    if (!valid) {
      this.emit('error', new Error('Merkle root verification failed! File may be corrupted.'));
      return;
    }

    const fileData = reconstructFile(allChunks);

    const fileInfo = {
      rootHash: this.rootHash,
      fileName: this.fileName,
      fileSize: this.fileSize,
      chunkCount: this.chunkCount,
      chunkHashes: this.chunkHashes
    };

    await this.node.chunkStore.putFile(fileInfo);

    if (!this.node.filePeers.has(this.rootHash)) {
      this.node.filePeers.set(this.rootHash, new Set());
    }
    this.node.filePeers.get(this.rootHash).add(this.node.nodeId);

    this.emit('complete', {
      fileData,
      fileInfo,
      stats: this.getStats()
    });
  }

  async _verifyMerkleRoot(leafHashes) {
    if (leafHashes.length === 0) return false;
    
    let currentLevel = [...leafHashes];
    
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
      currentLevel = nextLevel;
    }
    
    return currentLevel[0] === this.rootHash;
  }

  getStats() {
    const elapsed = (this.stats.endTime || Date.now()) - (this.stats.startTime || Date.now());
    const downloadedBytes = Array.from(this.chunks.values())
      .reduce((sum, c) => sum + c.data.length, 0);
    const speed = elapsed > 0 ? (downloadedBytes / (elapsed / 1000)) : 0;

    return {
      ...this.stats,
      progress: this.chunkCount > 0 ? this.stats.downloadedChunks / this.chunkCount : 0,
      speed,
      downloadedBytes,
      activeDownloads: this.activeDownloads,
      peerCount: this.peers.length
    };
  }

  _emitProgress() {
    this.emit('progress', this.getStats());
  }

  pause() {
    this.isRunning = false;
    this.emit('paused');
  }

  resume() {
    if (this.isRunning) return;
    const totalDone = this.stats.downloadedChunks + this.permanentlyFailed.size;
    if (totalDone >= this.chunkCount) return;
    
    this.isRunning = true;
    this._scheduleDownloads();
    this.emit('resumed');
  }

  cancel() {
    this.isRunning = false;
    this.downloadingChunks.clear();
    this.activeDownloads = 0;
    this.emit('cancelled');
  }

  addPeer(peerId) {
    if (!this.peers.includes(peerId) && peerId !== this.node.nodeId) {
      this.peers.push(peerId);
      this.emit('peer-added', peerId);
      if (this.isRunning) {
        this._scheduleDownloads();
      }
    }
  }
}
