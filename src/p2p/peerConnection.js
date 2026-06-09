import { MessageType, createMessage, serializeMessage, parseMessage } from './protocol.js';

const ICE_CONFIG = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' }
  ]
};

export class PeerConnection {
  constructor(nodeId, isInitiator = false, onMessage, onConnect, onDisconnect, onSignal) {
    this.nodeId = nodeId;
    this.isInitiator = isInitiator;
    this.onMessage = onMessage;
    this.onConnect = onConnect;
    this.onDisconnect = onDisconnect;
    this.onSignal = onSignal;
    
    this.pc = null;
    this.dataChannel = null;
    this.connected = false;
    this.pendingSignals = [];
    this.messageHandlers = new Map();
    this.requestPromises = new Map();
  }

  async init() {
    this.pc = new RTCPeerConnection(ICE_CONFIG);

    this.pc.onicecandidate = (event) => {
      if (event.candidate && this.onSignal) {
        this.onSignal(this.nodeId, {
          type: 'ice-candidate',
          candidate: event.candidate
        });
      }
    };

    this.pc.onconnectionstatechange = () => {
      const state = this.pc.connectionState;
      if (state === 'connected') {
        this.connected = true;
        if (this.onConnect) this.onConnect(this.nodeId);
      } else if (state === 'disconnected' || state === 'failed' || state === 'closed') {
        this.connected = false;
        if (this.onDisconnect) this.onDisconnect(this.nodeId);
      }
    };

    if (this.isInitiator) {
      this.dataChannel = this.pc.createDataChannel('p2p-fs', {
        ordered: true
      });
      this._setupDataChannel();
      const offer = await this.pc.createOffer();
      await this.pc.setLocalDescription(offer);
      if (this.onSignal) {
        this.onSignal(this.nodeId, {
          type: 'offer',
          sdp: offer
        });
      }
    } else {
      this.pc.ondatachannel = (event) => {
        this.dataChannel = event.channel;
        this._setupDataChannel();
      };
    }

    for (const signal of this.pendingSignals) {
      await this.handleSignal(signal);
    }
    this.pendingSignals = [];
  }

  _setupDataChannel() {
    this.dataChannel.onopen = () => {
      this.connected = true;
      if (this.onConnect) this.onConnect(this.nodeId);
    };

    this.dataChannel.onclose = () => {
      this.connected = false;
      if (this.onDisconnect) this.onDisconnect(this.nodeId);
    };

    this.dataChannel.onmessage = (event) => {
      try {
        const msg = parseMessage(event.data);
        if (this.requestPromises.has(msg.id)) {
          const resolve = this.requestPromises.get(msg.id);
          this.requestPromises.delete(msg.id);
          resolve(msg.payload);
        }
        if (this.onMessage) {
          this.onMessage(this.nodeId, msg);
        }
      } catch (e) {
        console.error('Failed to parse message:', e);
      }
    };
  }

  async handleSignal(signal) {
    if (!this.pc) {
      this.pendingSignals.push(signal);
      return;
    }

    try {
      if (signal.type === 'offer') {
        const signalingState = this.pc.signalingState;
        if (signalingState === 'have-local-offer' || signalingState === 'have-remote-offer') {
          return;
        }
        await this.pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
        const answer = await this.pc.createAnswer();
        await this.pc.setLocalDescription(answer);
        if (this.onSignal) {
          this.onSignal(this.nodeId, {
            type: 'answer',
            sdp: answer
          });
        }
      } else if (signal.type === 'answer') {
        const signalingState = this.pc.signalingState;
        if (signalingState !== 'have-local-offer') {
          return;
        }
        await this.pc.setRemoteDescription(new RTCSessionDescription(signal.sdp));
      } else if (signal.type === 'ice-candidate') {
        if (signal.candidate && this.pc.remoteDescription) {
          try {
            await this.pc.addIceCandidate(new RTCIceCandidate(signal.candidate));
          } catch (e) {
          }
        }
      }
    } catch (e) {
      console.error('Error handling signal:', e);
    }
  }

  send(type, payload = {}) {
    if (!this.connected || !this.dataChannel || this.dataChannel.readyState !== 'open') {
      return false;
    }
    const msg = createMessage(type, payload);
    try {
      this.dataChannel.send(serializeMessage(msg));
      return true;
    } catch (e) {
      console.error('Failed to send message:', e);
      return false;
    }
  }

  async request(type, payload = {}, timeout = 30000) {
    const msg = createMessage(type, payload);
    
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.requestPromises.delete(msg.id);
        reject(new Error('Request timeout'));
      }, timeout);

      this.requestPromises.set(msg.id, (response) => {
        clearTimeout(timer);
        resolve(response);
      });

      if (!this.connected || !this.dataChannel || this.dataChannel.readyState !== 'open') {
        clearTimeout(timer);
        this.requestPromises.delete(msg.id);
        reject(new Error('Not connected'));
        return;
      }

      try {
        this.dataChannel.send(serializeMessage(msg));
      } catch (e) {
        clearTimeout(timer);
        this.requestPromises.delete(msg.id);
        reject(e);
      }
    });
  }

  sendResponse(requestId, type, payload = {}) {
    const msg = {
      type,
      id: requestId,
      timestamp: Date.now(),
      payload
    };
    if (!this.connected || !this.dataChannel || this.dataChannel.readyState !== 'open') {
      return false;
    }
    try {
      this.dataChannel.send(serializeMessage(msg));
      return true;
    } catch (e) {
      return false;
    }
  }

  close() {
    if (this.dataChannel) {
      try { this.dataChannel.close(); } catch (e) {}
      this.dataChannel = null;
    }
    if (this.pc) {
      try { this.pc.close(); } catch (e) {}
      this.pc = null;
    }
    this.connected = false;
    this.requestPromises.clear();
  }
}
