import { useState, useRef } from 'react';

export default function FileUpload({ onUpload }) {
  const [isDragging, setIsDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [currentFile, setCurrentFile] = useState('');
  const fileInputRef = useRef(null);

  function handleDragOver(e) {
    e.preventDefault();
    setIsDragging(true);
  }

  function handleDragLeave() {
    setIsDragging(false);
  }

  function handleDrop(e) {
    e.preventDefault();
    setIsDragging(false);
    const files = e.dataTransfer.files;
    if (files.length > 0) {
      handleFile(files[0]);
    }
  }

  function handleClick() {
    fileInputRef.current?.click();
  }

  function handleFileChange(e) {
    const files = e.target.files;
    if (files.length > 0) {
      handleFile(files[0]);
    }
    e.target.value = '';
  }

  async function handleFile(file) {
    if (uploading) return;
    
    setUploading(true);
    setProgress(0);
    setCurrentFile(file.name);

    try {
      await onUpload(file, (p) => {
        setProgress(p);
      });
    } catch (e) {
      console.error('Upload failed:', e);
    } finally {
      setUploading(false);
      setCurrentFile('');
      setProgress(0);
    }
  }

  return (
    <div className="upload-section">
      <div
        className={`upload-dropzone ${isDragging ? 'dragover' : ''}`}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        onClick={handleClick}
      >
        <div className="icon">📁</div>
        <p>拖拽文件到这里，或点击选择文件</p>
        <input
          ref={fileInputRef}
          type="file"
          style={{ display: 'none' }}
          onChange={handleFileChange}
        />
      </div>
      
      {uploading && (
        <div style={{ marginTop: 12 }}>
          <div className="download-info">
            <span>{currentFile}</span>
            <span>{Math.round(progress * 100)}%</span>
          </div>
          <div className="progress-bar">
            <div className="progress-fill" style={{ width: `${progress * 100}%` }}></div>
          </div>
        </div>
      )}
    </div>
  );
}
