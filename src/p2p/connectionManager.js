import { EventEmitter } from '../utils/eventEmitter.js';
import { PeerConnection } from './peerConnection.js';
import { SignalingClient } from './signaling.js';

export class ConnectionManager extends EventEmitter {
  constructor(nodeId, signalingUrl) {
    super();
    this.nodeId = nodeId;
    this.signalingUrl = signalingUrl;
    this.connections = new Map();
    this.signaling = null;
    this.connectTimeoutMs = 10000;
  }

  async init() {
    this.signaling = new SignalingClient(this.signalingUrl, this.nodeId);
    
    this.signaling.on('signal', ({ from, signal }) => {
      this._handleIncomingSignal(from, signal);
    });

    this.signaling.on('new-peer', (peerId) => {
      this.emit('new-peer-discovered', peerId);
    });

    this.signaling.on('peers', (peers) => {
      for (const peer of peers) {
        if (peer.id !== this.nodeId) {
          this.emit('new-peer-discovered', peer.id);
        }
      }
    });

    await this.signaling.connect();
    this.signaling.getPeers();
  }

  async connectTo(peerId) {
    if (this.connections.has(peerId)) {
      const conn = this.connections.get(peerId);
      if (conn.connected) {
        return conn;
      }
      return conn;
    }

    const isInitiator = this.nodeId < peerId;

    const conn = new PeerConnection(
      peerId,
      isInitiator,
      (nodeId, msg) => this.emit('message', nodeId, msg),
      (nodeId) => this._onPeerConnect(nodeId),
      (nodeId) => this._onPeerDisconnect(nodeId),
      (nodeId, signal) => this._onSignal(nodeId, signal)
    );

    this.connections.set(peerId, conn);
    
    if (isInitiator) {
      const timeoutPromise = new Promise((_, reject) => {
        setTimeout(() => reject(new Error('Connection timeout')), this.connectTimeoutMs);
      });
      
      try {
        await Promise.race([
          conn.init(),
          timeoutPromise
        ]);
      } catch (e) {
        conn.close();
        this.connections.delete(peerId);
        throw e;
      }
    }

    return conn;
  }

  _handleIncomingSignal(fromPeerId, signal) {
    let conn = this.connections.get(fromPeerId);

    if (!conn) {
      conn = new PeerConnection(
        fromPeerId,
        false,
        (nodeId, msg) => this.emit('message', nodeId, msg),
        (nodeId) => this._onPeerConnect(nodeId),
        (nodeId) => this._onPeerDisconnect(nodeId),
        (nodeId, signal) => this._onSignal(nodeId, signal)
      );
      this.connections.set(fromPeerId, conn);
      conn.init();
    }

    if (signal.type === 'offer') {
      const existingConn = this.connections.get(fromPeerId);
      if (existingConn && existingConn.isInitiator) {
        if (this.nodeId > fromPeerId) {
          return;
        } else {
          existingConn.close();
          const newConn = new PeerConnection(
            fromPeerId,
            false,
            (nodeId, msg) => this.emit('message', nodeId, msg),
            (nodeId) => this._onPeerConnect(nodeId),
            (nodeId) => this._onPeerDisconnect(nodeId),
            (nodeId, signal) => this._onSignal(nodeId, signal)
          );
          this.connections.set(fromPeerId, newConn);
          newConn.init();
          newConn.handleSignal(signal);
          return;
        }
      }
    }

    conn.handleSignal(signal);
  }

  _onSignal(peerId, signal) {
    if (this.signaling && this.signaling.connected) {
      this.signaling.sendSignal(peerId, signal);
    }
  }

  _onPeerConnect(peerId) {
    this.emit('peer-connected', peerId);
  }

  _onPeerDisconnect(peerId) {
    this.emit('peer-disconnected', peerId);
    const conn = this.connections.get(peerId);
    if (conn) {
      conn.close();
      this.connections.delete(peerId);
    }
  }

  getConnection(peerId) {
    return this.connections.get(peerId);
  }

  isConnected(peerId) {
    const conn = this.connections.get(peerId);
    return conn ? conn.connected : false;
  }

  getConnectedPeers() {
    const peers = [];
    for (const [id, conn] of this.connections) {
      if (conn.connected) {
        peers.push(id);
      }
    }
    return peers;
  }

  get allConnections() {
    return Array.from(this.connections.values());
  }

  sendTo(peerId, type, payload) {
    const conn = this.connections.get(peerId);
    if (conn && conn.connected) {
      return conn.send(type, payload);
    }
    return false;
  }

  async requestFrom(peerId, type, payload, timeout) {
    const conn = this.connections.get(peerId);
    if (conn && conn.connected) {
      return conn.request(type, payload, timeout);
    }
    throw new Error('Not connected to peer: ' + peerId);
  }

  sendResponseTo(peerId, requestId, type, payload) {
    const conn = this.connections.get(peerId);
    if (conn && conn.connected) {
      return conn.sendResponse(requestId, type, payload);
    }
    return false;
  }

  disconnectFrom(peerId) {
    const conn = this.connections.get(peerId);
    if (conn) {
      conn.close();
      this.connections.delete(peerId);
    }
  }

  close() {
    for (const conn of this.connections.values()) {
      conn.close();
    }
    this.connections.clear();
    if (this.signaling) {
      this.signaling.close();
    }
  }
}
