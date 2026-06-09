import { EventEmitter } from '../utils/eventEmitter.js';
import { generateNodeId, xorDistance, compareDistance } from '../utils/hash.js';
import { RoutingTable } from './routingTable.js';
import { ConnectionManager } from './connectionManager.js';
import { ChunkStore } from './chunkStore.js';
import { MessageType } from './protocol.js';
import { chunkFile, buildMerkleTreeFromChunks, reconstructFile } from './merkle.js';

const ALPHA = 3;
const K = 20;
const MAX_SEARCH_TTL = 5;
const SEARCH_TIMEOUT = 8000;
const SEEN_SEARCH_TTL = 60000;

export class P2PNode extends EventEmitter {
  constructor(options = {}) {
    super();
    this.nodeId = options.nodeId || generateNodeId();
    this.signalingUrl = options.signalingUrl || 'ws://localhost:8080';
    
    this.routingTable = new RoutingTable(this.nodeId);
    this.connectionManager = new ConnectionManager(this.nodeId, this.signalingUrl);
    this.chunkStore = new ChunkStore();
    this.filePeers = new Map();
    
    this._pendingChunkRequests = new Map();
    this._peerFailures = new Map();
    this._maxPeerFailures = 3;
    
    this._seenSearchIds = new Map();
    this._activeSearches = new Map();
    this._searchCleanupInterval = null;
    
    this._heartbeatInterval = null;
    this._heartbeatIntervalMs = 15000;
    
    this._setupMessageHandlers();
  }

  async start() {
    await this.chunkStore.init();
    await this.connectionManager.init();

    this.connectionManager.on('peer-connected', (peerId) => {
      this._handlePeerConnected(peerId);
    });

    this.connectionManager.on('peer-disconnected', (peerId) => {
      this.routingTable.removeNode(peerId);
      this._peerFailures.delete(peerId);
      this.emit('routing-table-updated');
    });

    this.connectionManager.on('new-peer-discovered', (peerId) => {
      if (peerId !== this.nodeId && !this.routingTable.getNode(peerId)) {
        this.connectionManager.connectTo(peerId).catch(() => {});
      }
    });

    this.connectionManager.on('message', (peerId, msg) => {
      this._handleMessage(peerId, msg);
    });

    this._startHeartbeat();
    this._startSearchCleanup();
    this._refreshLocalFilesCache();
    this.emit('started', this.nodeId);
    return this;
  }

  _startSearchCleanup() {
    this._searchCleanupInterval = setInterval(() => {
      this._cleanupSeenSearches();
    }, SEEN_SEARCH_TTL / 2);
  }

  _startHeartbeat() {
    this._heartbeatInterval = setInterval(() => {
      this._doHeartbeat();
    }, this._heartbeatIntervalMs);
  }

  async _doHeartbeat() {
    const connectedPeers = this.connectionManager.getConnectedPeers();
    
    for (const peerId of connectedPeers) {
      try {
        await this.connectionManager.requestFrom(
          peerId,
          MessageType.PING,
          { nodeId: this.nodeId },
          5000
        );
        this._resetPeerFailures(peerId);
      } catch (e) {
        this._recordPeerFailure(peerId);
      }
    }
  }

  _setupMessageHandlers() {
    this._handlers = {
      [MessageType.PING]: this._handlePing.bind(this),
      [MessageType.FIND_NODE]: this._handleFindNode.bind(this),
      [MessageType.FIND_VALUE]: this._handleFindValue.bind(this),
      [MessageType.GET_CHUNK]: this._handleGetChunk.bind(this),
      [MessageType.ANNOUNCE_FILE]: this._handleAnnounceFile.bind(this),
      [MessageType.GET_PEERS]: this._handleGetPeers.bind(this),
      [MessageType.GET_FILE_INFO]: this._handleGetFileInfo.bind(this),
      [MessageType.SEARCH]: this._handleSearch.bind(this),
      [MessageType.SEARCH_RESP]: this._handleSearchResp.bind(this),
    };
  }

  _handleMessage(peerId, msg) {
    const handler = this._handlers[msg.type];
    if (handler) {
      handler(peerId, msg);
    }
  }

  _handlePeerConnected(peerId) {
    this.routingTable.addNode({ id: peerId });
    this.emit('peer-connected', peerId);
    this.emit('routing-table-updated');
    
    this._sendFindNode(peerId, this.nodeId);
  }

  async _handlePing(peerId, msg) {
    this.connectionManager.sendResponseTo(peerId, msg.id, MessageType.PONG, {
      nodeId: this.nodeId
    });
  }

  async _handleFindNode(peerId, msg) {
    const target = msg.payload.target;
    const closest = this.routingTable.findClosest(target, K);
    
    this.connectionManager.sendResponseTo(peerId, msg.id, MessageType.FIND_NODE_RESP, {
      nodes: closest.map(n => ({ id: n.id })),
      target
    });
  }

  async _handleFindValue(peerId, msg) {
    const key = msg.payload.key;
    const peers = this.filePeers.get(key) || [];
    
    if (peers.length > 0) {
      this.connectionManager.sendResponseTo(peerId, msg.id, MessageType.FIND_VALUE_RESP, {
        key,
        peers: [...peers]
      });
    } else {
      const closest = this.routingTable.findClosest(key, K);
      this.connectionManager.sendResponseTo(peerId, msg.id, MessageType.FIND_VALUE_RESP, {
        key,
        nodes: closest.map(n => ({ id: n.id }))
      });
    }
  }

  async _handleGetChunk(peerId, msg) {
    const hash = msg.payload.hash;
    const data = await this.chunkStore.getChunk(hash);
    
    if (data) {
      this.connectionManager.sendResponseTo(peerId, msg.id, MessageType.GET_CHUNK_RESP, {
        hash,
        data: Array.from(data),
        found: true
      });
    } else {
      this.connectionManager.sendResponseTo(peerId, msg.id, MessageType.GET_CHUNK_RESP, {
        hash,
        found: false
      });
    }
  }

  async _handleAnnounceFile(peerId, msg) {
    const rootHash = msg.payload.rootHash;
    const chunkCount = msg.payload.chunkCount;
    const fileName = msg.payload.fileName;
    const fileSize = msg.payload.fileSize;
    
    if (!this.filePeers.has(rootHash)) {
      this.filePeers.set(rootHash, new Set());
    }
    this.filePeers.get(rootHash).add(peerId);
    
    this.connectionManager.sendResponseTo(peerId, msg.id, MessageType.ANNOUNCE_FILE_RESP, {
      rootHash,
      success: true
    });

    this.emit('file-announced', { rootHash, peerId, fileName, fileSize, chunkCount });
  }

  async _handleGetPeers(peerId, msg) {
    const rootHash = msg.payload.rootHash;
    const peers = this.filePeers.get(rootHash) || [];
    
    this.connectionManager.sendResponseTo(peerId, msg.id, MessageType.GET_PEERS_RESP, {
      rootHash,
      peers: [...peers]
    });
  }

  async _handleGetFileInfo(peerId, msg) {
    const rootHash = msg.payload.rootHash;
    const fileInfo = await this.chunkStore.getFile(rootHash);
    
    if (fileInfo) {
      this.connectionManager.sendResponseTo(peerId, msg.id, MessageType.GET_FILE_INFO_RESP, {
        rootHash,
        found: true,
        fileName: fileInfo.fileName,
        fileSize: fileInfo.fileSize,
        chunkCount: fileInfo.chunkCount,
        chunkHashes: fileInfo.chunkHashes
      });
    } else {
      this.connectionManager.sendResponseTo(peerId, msg.id, MessageType.GET_FILE_INFO_RESP, {
        rootHash,
        found: false
      });
    }
  }

  _handleSearch(peerId, msg) {
    const { query, ttl, searchId } = msg.payload;
    
    if (!searchId || !query) return;
    
    if (this._seenSearchIds.has(searchId)) {
      return;
    }
    this._seenSearchIds.set(searchId, Date.now());
    
    const localResults = this._searchLocalFiles(query);
    
    if (localResults.length > 0) {
      this.connectionManager.sendTo(peerId, MessageType.SEARCH_RESP, {
        searchId,
        results: localResults,
        fromPeer: this.nodeId
      });
    }
    
    const newTtl = (ttl || MAX_SEARCH_TTL) - 1;
    if (newTtl <= 0) return;
    
    const neighbors = this.routingTable.findClosest(searchId, K).filter(n => n.id !== peerId);
    for (const neighbor of neighbors.slice(0, ALPHA)) {
      if (neighbor.id === peerId) continue;
      this.connectionManager.sendTo(neighbor.id, MessageType.SEARCH, {
        query,
        ttl: newTtl,
        searchId
      }).catch(() => {});
    }
  }

  _handleSearchResp(peerId, msg) {
    const { searchId, results, fromPeer } = msg.payload;
    
    if (!searchId || !results) return;
    
    const search = this._activeSearches.get(searchId);
    if (!search) return;
    
    for (const result of results) {
      const key = result.rootHash;
      if (!search.results.has(key)) {
        search.results.set(key, {
          ...result,
          fromPeers: new Set()
        });
      }
      search.results.get(key).fromPeers.add(fromPeer || peerId);
    }
    
    search.respondedPeers.add(peerId);
    this.emit('search-result', { searchId, results, from: peerId });
  }

  _searchLocalFiles(query) {
    const results = [];
    const files = this._localFilesCache || [];
    const lowerQuery = query.toLowerCase();
    
    for (const file of files) {
      if (file.fileName && file.fileName.toLowerCase().includes(lowerQuery)) {
        results.push({
          rootHash: file.rootHash,
          fileName: file.fileName,
          fileSize: file.fileSize,
          chunkCount: file.chunkCount
        });
      }
    }
    
    return results;
  }

  async searchFiles(query) {
    const searchId = this.nodeId + '-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
    
    const search = {
      id: searchId,
      query,
      results: new Map(),
      respondedPeers: new Set(),
      startTime: Date.now()
    };
    this._activeSearches.set(searchId, search);
    this._seenSearchIds.set(searchId, Date.now());
    
    await this._refreshLocalFilesCache();
    
    const localResults = this._searchLocalFiles(query);
    for (const result of localResults) {
      search.results.set(result.rootHash, {
        ...result,
        fromPeers: new Set([this.nodeId])
      });
    }
    
    const neighbors = this.routingTable.getAllNodes();
    const promises = [];
    
    for (const neighbor of neighbors.slice(0, K)) {
      const p = this.connectionManager.sendTo(neighbor.id, MessageType.SEARCH, {
        query,
        ttl: MAX_SEARCH_TTL,
        searchId
      }).catch(() => {});
      promises.push(p);
    }
    
    await Promise.allSettled(promises);
    
    return new Promise((resolve) => {
      const timeout = setTimeout(() => {
        this._activeSearches.delete(searchId);
        const results = Array.from(search.results.values()).map(r => ({
          ...r,
          fromPeers: Array.from(r.fromPeers),
          peerCount: r.fromPeers.size
        }));
        resolve(results);
      }, SEARCH_TIMEOUT);
      
      search.timeout = timeout;
    });
  }

  async _refreshLocalFilesCache() {
    try {
      this._localFilesCache = await this.chunkStore.listFiles();
    } catch (e) {
      this._localFilesCache = [];
    }
    return this._localFilesCache;
  }

  _cleanupSeenSearches() {
    const now = Date.now();
    for (const [id, timestamp] of this._seenSearchIds) {
      if (now - timestamp > SEEN_SEARCH_TTL) {
        this._seenSearchIds.delete(id);
      }
    }
  }

  _sendFindNode(peerId, target) {
    return this.connectionManager.sendTo(peerId, MessageType.FIND_NODE, { target });
  }

  async findNode(target) {
    const closest = this.routingTable.findClosest(target, ALPHA);
    const queried = new Set();
    const allNodes = new Map();
    
    let bestNodes = [...closest];

    while (true) {
      const toQuery = bestNodes.filter(n => !queried.has(n.id)).slice(0, ALPHA);
      
      if (toQuery.length === 0) break;

      const promises = toQuery.map(async (node) => {
        queried.add(node.id);
        try {
          const resp = await this.connectionManager.requestFrom(
            node.id,
            MessageType.FIND_NODE,
            { target },
            5000
          );
          this._resetPeerFailures(node.id);
          return resp.nodes || [];
        } catch (e) {
          this._recordPeerFailure(node.id);
          return [];
        }
      });

      const results = await Promise.all(promises);
      let newNodes = 0;

      for (const nodes of results) {
        for (const node of nodes) {
          if (!allNodes.has(node.id) && node.id !== this.nodeId) {
            allNodes.set(node.id, node);
            this.routingTable.addNode(node);
            newNodes++;
          }
        }
      }

      const allNodesList = Array.from(allNodes.values());
      allNodesList.sort((a, b) => {
        const distA = xorDistance(target, a.id);
        const distB = xorDistance(target, b.id);
        return compareDistance(distA, distB);
      });

      bestNodes = allNodesList.slice(0, K);

      if (newNodes === 0) break;
    }

    this.emit('routing-table-updated');
    return bestNodes.slice(0, K);
  }

  async uploadFile(file, onProgress) {
    const result = await chunkFile(file, onProgress);
    
    for (const chunk of result.chunks) {
      await this.chunkStore.putChunk(chunk.hash, chunk.data);
    }

    const tree = await buildMerkleTreeFromChunks(result.chunkHashes);
    const rootHash = tree.getRoot();

    const fileInfo = {
      rootHash,
      fileName: result.fileName,
      fileSize: result.fileSize,
      chunkCount: result.totalChunks,
      chunkHashes: result.chunkHashes,
      merkleLevels: tree.levels
    };

    await this.chunkStore.putFile(fileInfo);
    await this._refreshLocalFilesCache();

    if (!this.filePeers.has(rootHash)) {
      this.filePeers.set(rootHash, new Set());
    }
    this.filePeers.get(rootHash).add(this.nodeId);

    this.emit('file-added', fileInfo);

    return fileInfo;
  }

  async announceFile(rootHash) {
    const peers = this.routingTable.getAllNodes();
    const fileInfo = await this.chunkStore.getFile(rootHash);
    if (!fileInfo) return;
    
    for (const peer of peers) {
      this.connectionManager.sendTo(peer.id, MessageType.ANNOUNCE_FILE, {
        rootHash,
        chunkCount: fileInfo.chunkCount,
        fileName: fileInfo.fileName,
        fileSize: fileInfo.fileSize
      });
    }
  }

  async findFilePeers(rootHash) {
    const closest = this.routingTable.findClosest(rootHash, K);
    const allPeers = new Set();
    
    const localPeers = this.filePeers.get(rootHash) || [];
    for (const p of localPeers) {
      allPeers.add(p);
    }

    const promises = closest.map(async (node) => {
      try {
        const resp = await this.connectionManager.requestFrom(
          node.id,
          MessageType.GET_PEERS,
          { rootHash },
          10000
        );
        if (resp.peers) {
          for (const peer of resp.peers) {
            allPeers.add(peer);
          }
        }
      } catch (e) {
      }
    });

    await Promise.all(promises);
    return Array.from(allPeers);
  }

  async getChunkFromPeer(peerId, chunkHash) {
    const cacheKey = chunkHash;
    
    if (this._pendingChunkRequests.has(cacheKey)) {
      return this._pendingChunkRequests.get(cacheKey);
    }

    const request = this._doGetChunkFromPeer(peerId, chunkHash)
      .then((result) => {
        this._pendingChunkRequests.delete(cacheKey);
        return result;
      })
      .catch((err) => {
        this._pendingChunkRequests.delete(cacheKey);
        throw err;
      });

    this._pendingChunkRequests.set(cacheKey, request);
    return request;
  }

  async _doGetChunkFromPeer(peerId, chunkHash) {
    try {
      const resp = await this.connectionManager.requestFrom(
        peerId,
        MessageType.GET_CHUNK,
        { hash: chunkHash },
        30000
      );
      
      this._resetPeerFailures(peerId);
      
      if (resp.found && resp.data) {
        return new Uint8Array(resp.data);
      }
      return null;
    } catch (e) {
      this._recordPeerFailure(peerId);
      throw e;
    }
  }

  _recordPeerFailure(peerId) {
    const failures = (this._peerFailures.get(peerId) || 0) + 1;
    this._peerFailures.set(peerId, failures);
    
    if (failures >= this._maxPeerFailures) {
      this.routingTable.removeNode(peerId);
      this.connectionManager.disconnectFrom(peerId);
      this._peerFailures.delete(peerId);
      this.emit('peer-removed', peerId);
      this.emit('routing-table-updated');
    }
  }

  _resetPeerFailures(peerId) {
    this._peerFailures.delete(peerId);
  }

  async getFileInfoFromPeer(peerId, rootHash) {
    try {
      const resp = await this.connectionManager.requestFrom(
        peerId,
        MessageType.GET_FILE_INFO,
        { rootHash },
        15000
      );
      return resp.found ? resp : null;
    } catch (e) {
      return null;
    }
  }

  getPeerCount() {
    return this.routingTable.totalNodes;
  }

  getConnectedPeerCount() {
    return this.connectionManager.getConnectedPeers().length;
  }

  getNodeInfo() {
    const connectedPeers = this.connectionManager.getConnectedPeers();
    const allRoutingNodes = this.routingTable.getAllNodes().map(n => n.id);
    
    const relayPeers = allRoutingNodes.filter(id => 
      id !== this.nodeId && !connectedPeers.includes(id)
    );
    
    return {
      nodeId: this.nodeId,
      peerCount: this.getPeerCount(),
      connectedPeers,
      relayPeers,
      allKnownPeers: [...connectedPeers, ...relayPeers],
      routingTableBuckets: this.routingTable.bucketCount
    };
  }

  stop() {
    if (this._heartbeatInterval) {
      clearInterval(this._heartbeatInterval);
      this._heartbeatInterval = null;
    }
    if (this._searchCleanupInterval) {
      clearInterval(this._searchCleanupInterval);
      this._searchCleanupInterval = null;
    }
    
    for (const search of this._activeSearches.values()) {
      if (search.timeout) {
        clearTimeout(search.timeout);
      }
    }
    this._activeSearches.clear();
    this._seenSearchIds.clear();
    
    this._pendingChunkRequests.clear();
    this._peerFailures.clear();
    this.connectionManager.close();
    this.chunkStore.close();
    this.emit('stopped');
  }
}
