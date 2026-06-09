import { EventEmitter } from '../utils/eventEmitter.js';

export class SignalingClient extends EventEmitter {
  constructor(url, nodeId) {
    super();
    this.url = url;
    this.nodeId = nodeId;
    this.ws = null;
    this.connected = false;
    this.reconnectAttempts = 0;
    this.maxReconnectAttempts = 5;
    this.reconnectDelay = 1000;
    this.peerSignals = new Map();
  }

  connect() {
    return new Promise((resolve, reject) => {
      try {
        this.ws = new WebSocket(this.url);

        this.ws.onopen = () => {
          this.connected = true;
          this.reconnectAttempts = 0;
          this.send({
            type: 'register',
            nodeId: this.nodeId
          });
          this.emit('connected');
          resolve();
        };

        this.ws.onmessage = (event) => {
          try {
            const msg = JSON.parse(event.data);
            this._handleMessage(msg);
          } catch (e) {
            console.error('Failed to parse signaling message:', e);
          }
        };

        this.ws.onclose = () => {
          this.connected = false;
          this.emit('disconnected');
          this._tryReconnect();
        };

        this.ws.onerror = (error) => {
          console.error('Signaling WebSocket error:', error);
          if (!this.connected) {
            reject(error);
          }
        };
      } catch (e) {
        reject(e);
      }
    });
  }

  _tryReconnect() {
    if (this.reconnectAttempts >= this.maxReconnectAttempts) {
      return;
    }
    this.reconnectAttempts++;
    setTimeout(() => {
      this.connect().catch(() => {
        this._tryReconnect();
      });
    }, this.reconnectDelay * this.reconnectAttempts);
  }

  _handleMessage(msg) {
    switch (msg.type) {
      case 'peers':
        this.emit('peers', msg.peers);
        break;
      case 'signal':
        this.emit('signal', {
          from: msg.from,
          signal: msg.signal
        });
        break;
      case 'new-peer':
        this.emit('new-peer', msg.peerId);
        break;
      case 'peer-left':
        this.emit('peer-left', msg.peerId);
        break;
      case 'registered':
        this.emit('registered', msg.nodeId);
        break;
      default:
        this.emit(msg.type, msg);
    }
  }

  send(msg) {
    if (this.connected && this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
      return true;
    }
    return false;
  }

  sendSignal(toPeerId, signal) {
    return this.send({
      type: 'signal',
      from: this.nodeId,
      to: toPeerId,
      signal
    });
  }

  getPeers() {
    return this.send({
      type: 'get-peers'
    });
  }

  close() {
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.connected = false;
  }
}
