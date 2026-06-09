import { useState } from 'react';
import { useP2P } from './hooks/useP2P.js';
import FileUpload from './components/FileUpload.jsx';
import FileList from './components/FileList.jsx';
import NetworkTopology from './components/NetworkTopology.jsx';

const SIGNALING_URL = 'ws://localhost:8080';

export default function App() {
  const {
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
  } = useP2P(SIGNALING_URL);

  const [hashInput, setHashInput] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [showSearchResults, setShowSearchResults] = useState(false);

  async function handleUpload(file, onProgress) {
    return await uploadFile(file, onProgress);
  }

  async function handleDownload(fileInfo) {
    await downloadFile(fileInfo);
  }

  async function handleHashDownload() {
    if (!hashInput.trim()) return;
    await downloadByHash(hashInput.trim());
    setHashInput('');
  }

  async function handleSearch(e) {
    e.preventDefault();
    if (!searchQuery.trim()) {
      setShowSearchResults(false);
      return;
    }
    setShowSearchResults(true);
    await searchFiles(searchQuery.trim());
  }

  function clearSearch() {
    setSearchQuery('');
    setShowSearchResults(false);
  }

  function shortenId(id) {
    if (!id) return '';
    return id.slice(0, 8) + '...' + id.slice(-6);
  }

  function formatFileSize(bytes) {
    if (!bytes) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  }

  const peers = nodeInfo?.connectedPeers || [];

  return (
    <div className="app">
      <header className="header">
        <h1>🌐 P2P 文件系统</h1>
        <div className="node-info">
          <span>
            <div className={`status-dot ${isConnected ? '' : 'disconnected'}`}></div>
            {isConnected ? '已连接' : '未连接'}
          </span>
          <span title={nodeInfo?.nodeId}>
            节点: {shortenId(nodeInfo?.nodeId)}
          </span>
          <span>
            已连接 {peers.length} 个节点
          </span>
        </div>
      </header>

      <div className="main-content">
        <div className="panel">
          <div className="panel-title">
            <span>文件管理</span>
            <span style={{ fontSize: 12, color: '#64748b', fontWeight: 'normal' }}>
              共 {files.length} 个文件
            </span>
          </div>

          <FileUpload onUpload={handleUpload} />

          <form className="search-form" onSubmit={handleSearch}>
            <input
              type="text"
              className="search-input"
              placeholder="搜索文件名..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            <button type="submit" className="btn btn-secondary" disabled={isSearching}>
              {isSearching ? '搜索中...' : '搜索'}
            </button>
            {showSearchResults && (
              <button type="button" className="btn btn-secondary" onClick={clearSearch}>
                清除
              </button>
            )}
          </form>

          <div className="download-form">
            <input
              type="text"
              className="hash-input"
              placeholder="输入文件哈希以下载..."
              value={hashInput}
              onChange={(e) => setHashInput(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleHashDownload()}
            />
            <button className="btn btn-primary" onClick={handleHashDownload}>
              下载
            </button>
          </div>

          {showSearchResults ? (
            <div className="search-results">
              <div className="section-title">
                <span>搜索结果</span>
                <span style={{ fontSize: 12, color: '#64748b', fontWeight: 'normal' }}>
                  找到 {searchResults.length} 个文件
                </span>
              </div>
              {searchResults.length === 0 && !isSearching ? (
                <div className="empty-state">未找到匹配的文件</div>
              ) : (
                <div className="file-list">
                  {searchResults.map((file) => (
                    <div key={file.rootHash} className="file-item">
                      <div className="file-item-header">
                        <span className="file-name">{file.fileName}</span>
                        <span className="file-size">
                          {formatFileSize(file.fileSize)}
                        </span>
                      </div>
                      <div className="file-hash">{file.rootHash.slice(0, 16)}...</div>
                      <div className="file-meta">
                        <span>可用节点: {file.peerCount || 1}</span>
                        <span>块数: {file.chunkCount}</span>
                      </div>
                      <div className="file-actions">
                        <button 
                          className="btn btn-primary"
                          onClick={() => handleDownload(file)}
                        >
                          下载
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <FileList
              files={files}
              onDownload={handleDownload}
              onDelete={deleteFile}
              downloads={downloads}
              getDownloadStats={getDownloadStats}
            />
          )}
        </div>

        <div className="panel">
          <div className="panel-title">
            <span>网络拓扑</span>
          </div>

          <div className="stats-grid">
            <div className="stat-card">
              <div className="stat-value">{peers.length}</div>
              <div className="stat-label">已连接节点</div>
            </div>
            <div className="stat-card">
              <div className="stat-value">{nodeInfo?.peerCount || 0}</div>
              <div className="stat-label">路由表节点</div>
            </div>
            <div className="stat-card">
              <div className="stat-value">{nodeInfo?.routingTableBuckets || 0}</div>
              <div className="stat-label">活跃 K-Bucket</div>
            </div>
            <div className="stat-card">
              <div className="stat-value">{files.length}</div>
              <div className="stat-label">本地文件</div>
            </div>
          </div>

          <NetworkTopology
            nodeInfo={nodeInfo}
            connectedPeers={nodeInfo?.connectedPeers || []}
            relayPeers={nodeInfo?.relayPeers || []}
            selfId={nodeInfo?.nodeId}
          />
        </div>
      </div>
    </div>
  );
}
