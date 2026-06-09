import { useState, useEffect, useRef, useCallback } from 'react';
import { P2PNode } from '../p2p/node.js';
import { SwarmDownloader } from '../p2p/swarmDownloader.js';

export function useP2P(signalingUrl) {
  const [node, setNode] = useState(null);
  const [nodeInfo, setNodeInfo] = useState(null);
  const [files, setFiles] = useState([]);
  const [isConnected, setIsConnected] = useState(false);
  const [downloads, setDownloads] = useState(new Map());
  const [searchResults, setSearchResults] = useState([]);
  const [isSearching, setIsSearching] = useState(false);
  const downloadsRef = useRef(new Map());

  const updateFiles = useCallback(async (p2pNode) => {
    if (p2pNode && p2pNode.chunkStore) {
      const fileList = await p2pNode.chunkStore.listFiles();
      setFiles(fileList);
    }
  }, []);

  useEffect(() => {
    let p2pNode = null;
    let mounted = true;

    async function init() {
      try {
        p2pNode = new P2PNode({ signalingUrl });
        
        p2pNode.on('started', () => {
          if (mounted) {
            setNode(p2pNode);
            setIsConnected(true);
            setNodeInfo(p2pNode.getNodeInfo());
            updateFiles(p2pNode);
          }
        });

        p2pNode.on('peer-connected', () => {
          if (mounted) {
            setNodeInfo(p2pNode.getNodeInfo());
          }
        });

        p2pNode.on('routing-table-updated', () => {
          if (mounted) {
            setNodeInfo(p2pNode.getNodeInfo());
          }
        });

        p2pNode.on('file-added', () => {
          if (mounted) {
            updateFiles(p2pNode);
          }
        });

        await p2pNode.start();
      } catch (e) {
        console.error('Failed to start P2P node:', e);
      }
    }

    init();

    return () => {
      mounted = false;
      if (p2pNode) {
        p2pNode.stop();
      }
    };
  }, [signalingUrl, updateFiles]);

  const uploadFile = useCallback(async (file, onProgress) => {
    if (!node) return null;
    const fileInfo = await node.uploadFile(file, onProgress);
    await node.announceFile(fileInfo.rootHash);
    await updateFiles(node);
    return fileInfo;
  }, [node, updateFiles]);

  const _createDownloader = useCallback((fileInfo) => {
    if (!node) return null;
    
    const existing = downloadsRef.current.get(fileInfo.rootHash);
    if (existing) return existing;

    const downloader = new SwarmDownloader(node, fileInfo);
    
    downloader.on('progress', () => {
      setDownloads(new Map(downloadsRef.current));
    });

    downloader.on('complete', async () => {
      await updateFiles(node);
      setDownloads(new Map(downloadsRef.current));
    });

    downloader.on('error', (err) => {
      console.error('Download error:', err);
    });

    downloadsRef.current.set(fileInfo.rootHash, downloader);
    return downloader;
  }, [node, updateFiles]);

  const startDownload = useCallback((fileInfo) => {
    const downloader = _createDownloader(fileInfo);
    if (downloader && !downloader.isRunning) {
      downloader.start();
      setDownloads(new Map(downloadsRef.current));
    }
    return downloader;
  }, [_createDownloader]);

  const downloadFile = useCallback(async (fileInfo) => {
    if (!node) return { error: 'Node not ready' };

    const allChunksExist = fileInfo.chunkHashes && fileInfo.chunkHashes.length > 0
      ? (await Promise.all(fileInfo.chunkHashes.map(h => node.chunkStore.hasChunk(h)))).every(Boolean)
      : false;

    if (allChunksExist) {
      const chunks = [];
      for (let i = 0; i < fileInfo.chunkHashes.length; i++) {
        const data = await node.chunkStore.getChunk(fileInfo.chunkHashes[i]);
        if (data) {
          chunks.push({ index: i, data });
        }
      }
      
      const sorted = chunks.sort((a, b) => a.index - b.index);
      const totalSize = sorted.reduce((sum, c) => sum + c.data.length, 0);
      const result = new Uint8Array(totalSize);
      let offset = 0;
      for (const chunk of sorted) {
        result.set(chunk.data, offset);
        offset += chunk.data.length;
      }

      const blob = new Blob([result], { type: 'application/octet-stream' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileInfo.fileName;
      a.click();
      URL.revokeObjectURL(url);
      
      return { saved: true };
    }

    const downloader = startDownload(fileInfo);
    return { started: true, downloader };
  }, [node, startDownload]);

  const downloadByHash = useCallback(async (rootHash) => {
    if (!node) return { error: 'Node not ready' };

    const existingFile = await node.chunkStore.getFile(rootHash);
    if (existingFile && existingFile.chunkHashes && existingFile.chunkHashes.length > 0) {
      return downloadFile(existingFile);
    }

    const existingDownload = downloadsRef.current.get(rootHash);
    if (existingDownload) {
      return { started: true, downloader: existingDownload };
    }

    const downloader = await SwarmDownloader.fromRootHash(node, rootHash);
    
    downloader.on('progress', () => {
      setDownloads(new Map(downloadsRef.current));
    });

    downloader.on('complete', async () => {
      await updateFiles(node);
      setDownloads(new Map(downloadsRef.current));
    });

    downloader.on('error', (err) => {
      console.error('Download error:', err);
    });

    const started = await downloader.start();
    
    if (started) {
      downloadsRef.current.set(rootHash, downloader);
      setDownloads(new Map(downloadsRef.current));
      return { started: true, downloader };
    } else {
      return { error: 'Failed to start download' };
    }
  }, [node, downloadFile, updateFiles]);

  const deleteFile = useCallback(async (rootHash) => {
    if (!node) return;
    await node.chunkStore.deleteFile(rootHash);
    await updateFiles(node);
  }, [node, updateFiles]);

  const searchFiles = useCallback(async (query) => {
    if (!node || !query.trim()) {
      setSearchResults([]);
      return [];
    }
    
    setIsSearching(true);
    try {
      const results = await node.searchFiles(query.trim());
      setSearchResults(results);
      return results;
    } finally {
      setIsSearching(false);
    }
  }, [node]);

  const getDownloadStats = useCallback((rootHash) => {
    const downloader = downloadsRef.current.get(rootHash);
    if (downloader) {
      return downloader.getStats();
    }
    return null;
  }, []);

  return {
    node,
    nodeInfo,
    files,
    isConnected,
    downloads,
    searchResults,
    isSearching,
    uploadFile,
    downloadFile,
    deleteFile,
    downloadByHash,
    searchFiles,
    getDownloadStats
  };
}
