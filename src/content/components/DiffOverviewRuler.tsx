import React, { useEffect, useRef, useState } from 'react';

export interface OverviewMarker {
  startRatio: number; // 0..1
  endRatio: number; // 0..1
  kind: 'addition' | 'deletion' | 'modified' | 'thread';
}

interface DiffOverviewRulerProps {
  scrollElement: HTMLElement | null;
  markers: OverviewMarker[];
}

export const DiffOverviewRuler: React.FC<DiffOverviewRulerProps> = ({
  scrollElement,
  markers,
}) => {
  const railRef = useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState({ topPct: 0, heightPct: 100 });

  useEffect(() => {
    if (!scrollElement) return;

    const syncViewport = () => {
      const { scrollTop, scrollHeight, clientHeight } = scrollElement;
      if (scrollHeight <= 0 || clientHeight <= 0) {
        setViewport({ topPct: 0, heightPct: 100 });
        return;
      }
      const heightPct = Math.min(100, Math.max(6, (clientHeight / scrollHeight) * 100));
      const maxScroll = Math.max(1, scrollHeight - clientHeight);
      const topPct = (scrollTop / maxScroll) * (100 - heightPct);
      setViewport({ topPct, heightPct });
    };

    syncViewport();
    scrollElement.addEventListener('scroll', syncViewport, { passive: true });
    const resizeObserver = new ResizeObserver(syncViewport);
    resizeObserver.observe(scrollElement);

    return () => {
      scrollElement.removeEventListener('scroll', syncViewport);
      resizeObserver.disconnect();
    };
  }, [scrollElement, markers]);

  const scrollToClientY = (clientY: number) => {
    if (!scrollElement || !railRef.current) return;
    const rect = railRef.current.getBoundingClientRect();
    if (rect.height <= 0) return;
    const ratio = Math.min(1, Math.max(0, (clientY - rect.top) / rect.height));
    const maxScroll = Math.max(0, scrollElement.scrollHeight - scrollElement.clientHeight);
    scrollElement.scrollTo({
      top: ratio * maxScroll,
      behavior: 'auto',
    });
  };

  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    scrollToClientY(e.clientY);

    const onMove = (moveEvent: MouseEvent) => {
      scrollToClientY(moveEvent.clientY);
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  return (
    <div
      ref={railRef}
      className="ado-overview-ruler"
      title="Diff overview ruler (click or drag to jump)"
      onMouseDown={handleMouseDown}
    >
      <div
        className="ado-overview-viewport"
        style={{
          top: `${viewport.topPct}%`,
          height: `${viewport.heightPct}%`,
        }}
      />
      {markers.map((marker, idx) => {
        const topPct = Math.min(99, Math.max(0, marker.startRatio * 100));
        const heightPct = Math.max(
          marker.kind === 'thread' ? 1.5 : 1,
          (marker.endRatio - marker.startRatio) * 100
        );
        return (
          <div
            key={idx}
            className={`ado-overview-marker ado-overview-${marker.kind}`}
            style={{
              top: `${topPct}%`,
              height: `${Math.min(100 - topPct, heightPct)}%`,
            }}
          />
        );
      })}
    </div>
  );
};
