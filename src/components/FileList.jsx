import { useState, useEffect } from 'react';

function formatSize(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  return (bytes / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
}

function formatSpeed(bytesPerSec) {
  if (bytesPerSec < 1024) return bytesPerSec.toFixed(0) + ' B/s';
  if (bytesPerSec < 1024 * 1024) return (bytesPerSec / 1024).toFixed(1) + ' KB/s';
  return (bytesPerSec / (1024 * 1024)).toFixed(2) + ' MB/s';
}

export default function FileList({ files, onDownload, onDelete, downloads, getDownloadStats }) {
  const [, forceUpdate] = useState(0);

  useEffect(() => {
    const interval = setInterval(() => {
      forceUpdate(x => x + 1);
    }, 500);
    return () => clearInterval(interval);
  }, []);

  function handleDownload(file) {
    if (onDownload) {
      onDownload(file);
    }
  }

  function handleDelete(rootHash) {
    if (onDelete) {
      onDelete(rootHash);
    }
  }

  function downloadFile(file) {
    const blob = new Blob([file], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = file.name || 'download';
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="file-list">
      {files.length === 0 && (
        <div className="empty-state">
          暂无文件，上传一个文件开始分享吧
        </div>
      )}
      
      {files.map((file) => {
        const downloadStats = getDownloadStats ? getDownloadStats(file.rootHash) : null;
        const isDownloading = downloadStats && downloadStats.progress < 1;

        return (
          <div key={file.rootHash} className="file-item">
          <div className="file-item-header">
            <div className="file-name" title={file.fileName}>{file.fileName}</div>
            <div className="file-size">{formatSize(file.fileSize)}</div>
          </div>
          
          <div className="file-hash" title={file.rootHash}>
            {file.rootHash.slice(0, 32)}...
          </div>

          {isDownloading && (
            <>
              <div className="download-info">
                <span>下载中... {Math.round(downloadStats.progress * 100)}%</span>
                <span>{formatSpeed(downloadStats.speed)}</span>
              </div>
              <div className="progress-bar">
                <div 
                  className="progress-fill" 
                  style={{ width: `${downloadStats.progress * 100}%` }}></div>
              </div>
            </>
          )}

          <div className="file-actions">
            {!isDownloading ? (
            <button
              className="btn btn-primary"
              onClick={() => handleDownload(file)}
            >
              下载
            </button>
            ) : (
              <span style={{ fontSize: 12, color: '#94a3b8' }}>
                {downloadStats.downloadedChunks}/{downloadStats.totalChunks} 块 · {downloadStats.peerCount} 个节点
              </span>
            )}
            <button
              className="btn btn-danger"
              onClick={() => handleDelete(file.rootHash)}
            >
              删除
            </button>
          </div>
        </div>
        );
      })}
    </div>
  );
}
