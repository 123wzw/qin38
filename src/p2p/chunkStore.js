class LRUCache {
  constructor(maxSize) {
    this.maxSize = maxSize;
    this.cache = new Map();
    this._hits = 0;
    this._misses = 0;
  }

  get(key) {
    if (!this.cache.has(key)) {
      this._misses++;
      return undefined;
    }
    const value = this.cache.get(key);
    this.cache.delete(key);
    this.cache.set(key, value);
    this._hits++;
    return value;
  }

  set(key, value) {
    if (this.cache.has(key)) {
      this.cache.delete(key);
    } else if (this.cache.size >= this.maxSize) {
      const firstKey = this.cache.keys().next().value;
      this.cache.delete(firstKey);
    }
    this.cache.set(key, value);
  }

  has(key) {
    return this.cache.has(key);
  }

  delete(key) {
    this.cache.delete(key);
  }

  clear() {
    this.cache.clear();
  }

  get size() {
    return this.cache.size;
  }

  get stats() {
    return { hits: this._hits, misses: this._misses, size: this.cache.size };
  }
}

export class ChunkStore {
  constructor(dbName = 'p2p-fs-chunks', options = {}) {
    this.dbName = dbName;
    this.db = null;
    this._initPromise = null;
    
    this.maxCacheSize = options.maxCacheSize || 128;
    this._cache = new LRUCache(this.maxCacheSize);
  }

  init() {
    if (this._initPromise) return this._initPromise;

    this._initPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(this.dbName, 1);

      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        this.db = request.result;
        resolve();
      };

      request.onupgradeneeded = (event) => {
        const db = event.target.result;

        if (!db.objectStoreNames.contains('chunks')) {
          const chunkStore = db.createObjectStore('chunks', { keyPath: 'hash' });
          chunkStore.createIndex('size', 'size', { unique: false });
        }

        if (!db.objectStoreNames.contains('files')) {
          const fileStore = db.createObjectStore('files', { keyPath: 'rootHash' });
          fileStore.createIndex('fileName', 'fileName', { unique: false });
          fileStore.createIndex('addedAt', 'addedAt', { unique: false });
        }
      };
    });

    return this._initPromise;
  }

  async putChunk(hash, data) {
    this._cache.set(hash, data);
    await this.init();
    return new Promise((resolve, reject) => {
      const transaction = this.db.transaction(['chunks'], 'readwrite');
      const store = transaction.objectStore('chunks');
      const request = store.put({
        hash,
        data,
        size: data.length,
        createdAt: Date.now(),
        lastAccessed: Date.now()
      });
      request.onsuccess = () => resolve(true);
      request.onerror = () => reject(request.error);
    });
  }

  async getChunk(hash) {
    const cached = this._cache.get(hash);
    if (cached !== undefined) {
      return cached;
    }
    
    await this.init();
    const data = await new Promise((resolve, reject) => {
      const transaction = this.db.transaction(['chunks'], 'readonly');
      const store = transaction.objectStore('chunks');
      const request = store.get(hash);
      request.onsuccess = () => {
        resolve(request.result ? request.result.data : null);
      };
      request.onerror = () => reject(request.error);
    });
    
    if (data !== null) {
      this._cache.set(hash, data);
    }
    
    return data;
  }

  async hasChunk(hash) {
    if (this._cache.has(hash)) {
      return true;
    }
    
    await this.init();
    return new Promise((resolve, reject) => {
      const transaction = this.db.transaction(['chunks'], 'readonly');
      const store = transaction.objectStore('chunks');
      const request = store.getKey(hash);
      request.onsuccess = () => {
        const exists = request.result !== undefined;
        resolve(exists);
      };
      request.onerror = () => reject(request.error);
    });
  }

  async deleteChunk(hash) {
    this._cache.delete(hash);
    await this.init();
    return new Promise((resolve, reject) => {
      const transaction = this.db.transaction(['chunks'], 'readwrite');
      const store = transaction.objectStore('chunks');
      const request = store.delete(hash);
      request.onsuccess = () => resolve(true);
      request.onerror = () => reject(request.error);
    });
  }

  async putFile(fileInfo) {
    await this.init();
    return new Promise((resolve, reject) => {
      const transaction = this.db.transaction(['files'], 'readwrite');
      const store = transaction.objectStore('files');
      const record = {
        ...fileInfo,
        addedAt: Date.now()
      };
      const request = store.put(record);
      request.onsuccess = () => resolve(true);
      request.onerror = () => reject(request.error);
    });
  }

  async getFile(rootHash) {
    await this.init();
    return new Promise((resolve, reject) => {
      const transaction = this.db.transaction(['files'], 'readonly');
      const store = transaction.objectStore('files');
      const request = store.get(rootHash);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error);
    });
  }

  async listFiles() {
    await this.init();
    return new Promise((resolve, reject) => {
      const transaction = this.db.transaction(['files'], 'readonly');
      const store = transaction.objectStore('files');
      const request = store.getAll();
      request.onsuccess = () => {
        const files = request.result || [];
        files.sort((a, b) => b.addedAt - a.addedAt);
        resolve(files);
      };
      request.onerror = () => reject(request.error);
    });
  }

  async deleteFile(rootHash) {
    await this.init();
    const file = await this.getFile(rootHash);
    if (!file) return false;

    if (file.chunkHashes) {
      for (const hash of file.chunkHashes) {
        this._cache.delete(hash);
      }
    }

    return new Promise((resolve, reject) => {
      const transaction = this.db.transaction(['files', 'chunks'], 'readwrite');
      const fileStore = transaction.objectStore('files');
      const chunkStore = transaction.objectStore('chunks');

      fileStore.delete(rootHash);

      if (file.chunkHashes) {
        for (const hash of file.chunkHashes) {
          chunkStore.delete(hash);
        }
      }

      transaction.oncomplete = () => resolve(true);
      transaction.onerror = () => reject(transaction.error);
    });
  }

  async getStats() {
    await this.init();
    return new Promise((resolve, reject) => {
      const transaction = this.db.transaction(['chunks', 'files'], 'readonly');
      const chunkStore = transaction.objectStore('chunks');
      const fileStore = transaction.objectStore('files');

      let chunkCount = 0;
      let totalSize = 0;
      let fileCount = 0;

      const chunkCursor = chunkStore.openCursor();
      chunkCursor.onsuccess = (event) => {
        const cursor = event.target.result;
        if (cursor) {
          chunkCount++;
          totalSize += cursor.value.size;
          cursor.continue();
        }
      };

      const fileCursor = fileStore.openCursor();
      fileCursor.onsuccess = (event) => {
        const cursor = event.target.result;
        if (cursor) {
          fileCount++;
          cursor.continue();
        }
      };

      transaction.oncomplete = () => {
        resolve({
          chunkCount,
          totalSize,
          fileCount,
          cacheSize: this._cache.size,
          cacheStats: this._cache.stats
        });
      };
      transaction.onerror = () => reject(transaction.error);
    });
  }

  async evictOldChunks(maxAgeMs = 7 * 24 * 60 * 60 * 1000) {
    await this.init();
    const cutoff = Date.now() - maxAgeMs;
    const toDelete = [];

    return new Promise((resolve, reject) => {
      const transaction = this.db.transaction(['chunks'], 'readwrite');
      const store = transaction.objectStore('chunks');
      const request = store.openCursor();

      request.onsuccess = (event) => {
        const cursor = event.target.result;
        if (cursor) {
          const lastAccess = cursor.value.lastAccessed || cursor.value.createdAt || 0;
          if (lastAccess < cutoff) {
            toDelete.push(cursor.value.hash);
            this._cache.delete(cursor.value.hash);
            cursor.delete();
          }
          cursor.continue();
        }
      };

      transaction.oncomplete = () => resolve(toDelete.length);
      transaction.onerror = () => reject(transaction.error);
    });
  }

  clearCache() {
    this._cache.clear();
  }

  close() {
    this._cache.clear();
    if (this.db) {
      this.db.close();
      this.db = null;
    }
    this._initPromise = null;
  }
}
