import { useRef, useEffect, useState } from 'react';

export default function NetworkTopology({ nodeInfo, connectedPeers, relayPeers, selfId }) {
  const canvasRef = useRef(null);
  const animationRef = useRef(null);
  const nodesRef = useRef([]);
  const [dimensions, setDimensions] = useState({ width: 0, height: 0 });
  const containerRef = useRef(null);

  useEffect(() => {
    function updateDimensions() {
      if (containerRef.current) {
        const rect = containerRef.current.getBoundingClientRect();
        setDimensions({
          width: rect.width,
          height: rect.height
        });
      }
    }

    updateDimensions();
    window.addEventListener('resize', updateDimensions);
    return () => window.removeEventListener('resize', updateDimensions);
  }, []);

  useEffect(() => {
    if (!selfId) return;

    const connected = connectedPeers || [];
    const relays = relayPeers || [];
    const allPeers = [...connected, ...relays];
    
    const existingNodes = nodesRef.current;
    const newNodes = [];

    const centerX = dimensions.width / 2;
    const centerY = dimensions.height / 2;
    const maxRadius = Math.min(centerX, centerY) * 0.8;

    for (let i = 0; i < allPeers.length; i++) {
      const peerId = allPeers[i];
      const isDirect = connected.includes(peerId);
      const existing = existingNodes.find(n => n.id === peerId);
      
      if (existing) {
        newNodes.push({ ...existing, isDirect });
      } else {
        const angle = (i / Math.max(allPeers.length, 1)) * Math.PI * 2;
        const radius = isDirect 
          ? maxRadius * 0.5 
          : maxRadius * 0.75;
        newNodes.push({
          id: peerId,
          x: centerX + Math.cos(angle) * radius,
          y: centerY + Math.sin(angle) * radius,
          vx: 0,
          vy: 0,
          isSelf: false,
          isDirect
        });
      }
    }

    const selfNode = {
      id: selfId,
      x: centerX,
      y: centerY,
      vx: 0,
      vy: 0,
      isSelf: true,
      isDirect: true
    };

    nodesRef.current = [selfNode, ...newNodes];
  }, [connectedPeers, relayPeers, selfId, dimensions]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || dimensions.width === 0) return;

    const ctx = canvas.getContext('2d');
    let time = 0;

    function animate() {
      time += 0.016;
      const nodes = nodesRef.current;
      const selfNode = nodes.find(n => n.isSelf);
      
      ctx.clearRect(0, 0, dimensions.width, dimensions.height);

      const centerX = dimensions.width / 2;
      const centerY = dimensions.height / 2;
      const maxRadius = Math.min(centerX, centerY) * 0.85;

      for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i];
        if (node.isSelf) continue;

        const dx = node.x - centerX;
        const dy = node.y - centerY;
        const dist = Math.sqrt(dx * dx + dy * dy);
        
        const targetRadius = node.isDirect ? maxRadius * 0.5 : maxRadius * 0.75;
        
        if (dist > 0) {
          const force = (dist - targetRadius) * 0.002;
          node.vx -= (dx / dist) * force;
          node.vy -= (dy / dist) * force;
        }

        for (let j = 0; j < nodes.length; j++) {
          if (i === j) continue;
          const other = nodes[j];
          const ddx = node.x - other.x;
          const ddy = node.y - other.y;
          const d = Math.sqrt(ddx * ddx + ddy * ddy);
          const minDist = node.isDirect ? 70 : 50;
          if (d > 0 && d < minDist) {
            const repel = (minDist - d) * 0.1;
            node.vx += (ddx / d) * repel;
            node.vy += (ddy / d) * repel;
          }
        }

        node.vx *= 0.95;
        node.vy *= 0.95;
        node.x += node.vx;
        node.y += node.vy;

        const newDist = Math.sqrt(
          Math.pow(node.x - centerX, 2) + Math.pow(node.y - centerY, 2)
        );
        if (newDist > maxRadius) {
          const angle = Math.atan2(node.y - centerY, node.x - centerX);
          node.x = centerX + Math.cos(angle) * maxRadius;
          node.y = centerY + Math.sin(angle) * maxRadius;
          node.vx *= -0.3;
          node.vy *= -0.3;
        }
      }

      if (selfNode) {
        for (const node of nodes) {
          if (node.isSelf) continue;
          
          ctx.beginPath();
          ctx.moveTo(selfNode.x, selfNode.y);
          ctx.lineTo(node.x, node.y);
          
          if (node.isDirect) {
            ctx.strokeStyle = 'rgba(56, 189, 248, 0.6)';
            ctx.lineWidth = 2;
            ctx.setLineDash([]);
          } else {
            ctx.strokeStyle = 'rgba(251, 146, 60, 0.4)';
            ctx.lineWidth = 1;
            ctx.setLineDash([5, 5]);
          }
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }

      for (const node of nodes) {
        const radius = node.isSelf ? 12 : (node.isDirect ? 8 : 6);
        
        const gradient = ctx.createRadialGradient(
          node.x, node.y, 0,
          node.x, node.y, radius * 2
        );
        
        if (node.isSelf) {
          gradient.addColorStop(0, 'rgba(34, 197, 94, 0.6)');
          gradient.addColorStop(1, 'rgba(34, 197, 94, 0)');
        } else if (node.isDirect) {
          gradient.addColorStop(0, 'rgba(56, 189, 248, 0.4)');
          gradient.addColorStop(1, 'rgba(56, 189, 248, 0)');
        } else {
          gradient.addColorStop(0, 'rgba(251, 146, 60, 0.3)');
          gradient.addColorStop(1, 'rgba(251, 146, 60, 0)');
        }
        
        ctx.beginPath();
        ctx.arc(node.x, node.y, radius * 2, 0, Math.PI * 2);
        ctx.fillStyle = gradient;
        ctx.fill();

        ctx.beginPath();
        ctx.arc(node.x, node.y, radius, 0, Math.PI * 2);
        
        if (node.isSelf) {
          ctx.fillStyle = '#22c55e';
        } else if (node.isDirect) {
          ctx.fillStyle = '#38bdf8';
        } else {
          ctx.fillStyle = '#fb923c';
        }
        ctx.fill();

        if (node.isSelf) {
          ctx.beginPath();
          ctx.arc(node.x, node.y, radius + 3, 0, Math.PI * 2);
          ctx.strokeStyle = `rgba(34, 197, 94, ${0.3 + 0.2 * Math.sin(time * 2)})`;
          ctx.lineWidth = 2;
          ctx.stroke();
        }
      }

      animationRef.current = requestAnimationFrame(animate);
    }

    animate();

    return () => {
      if (animationRef.current) {
        cancelAnimationFrame(animationRef.current);
      }
    };
  }, [dimensions]);

  return (
    <div className="topology-panel" ref={containerRef} style={{ flex: 1, minHeight: 0 }}>
      <canvas
        ref={canvasRef}
        className="topology-canvas"
        width={dimensions.width}
        height={dimensions.height}
        style={{ width: '100%', height: '100%' }}
      />
      <div className="topology-legend">
        <div className="legend-item">
          <div className="legend-dot self"></div>
          <span>本节点</span>
        </div>
        <div className="legend-item">
          <div className="legend-dot peer-direct"></div>
          <span>直连节点</span>
        </div>
        <div className="legend-item">
          <div className="legend-dot peer-relay"></div>
          <span>中继节点</span>
        </div>
        <div className="legend-item">
          <div className="legend-line direct"></div>
          <span>直接连接</span>
        </div>
        <div className="legend-item">
          <div className="legend-line relay"></div>
          <span>中继路由</span>
        </div>
      </div>
    </div>
  );
}
