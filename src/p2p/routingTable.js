import { xorDistance, compareDistance, distanceToBucketIndex } from '../utils/hash.js';

const K_BUCKET_SIZE = 20;
const BUCKET_COUNT = 256;

export class KBucket {
  constructor(index) {
    this.index = index;
    this.nodes = [];
  }

  add(node) {
    const existingIndex = this.nodes.findIndex(n => n.id === node.id);
    if (existingIndex !== -1) {
      this.nodes.splice(existingIndex, 1);
      this.nodes.push(node);
      return false;
    }

    if (this.nodes.length < K_BUCKET_SIZE) {
      this.nodes.push(node);
      return true;
    }

    return false;
  }

  remove(nodeId) {
    const index = this.nodes.findIndex(n => n.id === nodeId);
    if (index !== -1) {
      this.nodes.splice(index, 1);
      return true;
    }
    return false;
  }

  has(nodeId) {
    return this.nodes.some(n => n.id === nodeId);
  }

  get size() {
    return this.nodes.length;
  }
}

export class RoutingTable {
  constructor(selfId) {
    this.selfId = selfId;
    this.buckets = new Array(BUCKET_COUNT).fill(null).map((_, i) => new KBucket(i));
  }

  addNode(node) {
    if (node.id === this.selfId) return { added: false, bucketFull: false };

    const distance = xorDistance(this.selfId, node.id);
    const bucketIndex = distanceToBucketIndex(distance);
    const bucket = this.buckets[bucketIndex];
    
    const added = bucket.add(node);
    return {
      added,
      bucketFull: !added && bucket.size >= K_BUCKET_SIZE,
      bucketIndex
    };
  }

  removeNode(nodeId) {
    for (const bucket of this.buckets) {
      if (bucket.remove(nodeId)) {
        return true;
      }
    }
    return false;
  }

  findClosest(targetId, count = K_BUCKET_SIZE) {
    const allNodes = [];
    for (const bucket of this.buckets) {
      for (const node of bucket.nodes) {
        allNodes.push({
          node,
          distance: xorDistance(this.selfId, node.id)
        });
      }
    }

    const targetDistance = xorDistance(this.selfId, targetId);
    allNodes.sort((a, b) => {
      const aToTarget = xorDistance(a.node.id, targetId);
      const bToTarget = xorDistance(b.node.id, targetId);
      return compareDistance(aToTarget, bToTarget);
    });

    return allNodes.slice(0, count).map(n => n.node);
  }

  getNode(nodeId) {
    for (const bucket of this.buckets) {
      const node = bucket.nodes.find(n => n.id === nodeId);
      if (node) return node;
    }
    return null;
  }

  getAllNodes() {
    const nodes = [];
    for (const bucket of this.buckets) {
      for (const node of bucket.nodes) {
        nodes.push(node);
      }
    }
    return nodes;
  }

  get bucketCount() {
    return this.buckets.filter(b => b.size > 0).length;
  }

  get totalNodes() {
    return this.buckets.reduce((sum, b) => sum + b.size, 0);
  }
}
