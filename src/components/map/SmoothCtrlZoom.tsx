import { useEffect, type FC } from 'react';
import { useMap } from 'react-leaflet';
import L from 'leaflet';

interface SmoothCtrlZoomProps {
  /** Zoom levels changed per standard mouse wheel tick when Ctrl is held (default 0.15). */
  ctrlStep?: number;
}

/**
 * Intercepts Ctrl + mouse wheel over a Leaflet map to zoom in/out slowly and
 * smoothly around the cursor without triggering browser page zoom.
 */
export const SmoothCtrlZoom: FC<SmoothCtrlZoomProps> = ({ ctrlStep = 0.15 }) => {
  const map = useMap();

  useEffect(() => {
    const container = map.getContainer();
    if (!container) return;

    const handleWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      e.stopPropagation();

      if (e.deltaY === 0) return;

      // Normalize across trackpads (small deltaY) and mouse wheels (~100-120px)
      const normalized = Math.max(-1, Math.min(1, -e.deltaY / 120));
      const deltaZoom = normalized * ctrlStep;
      const minZ = map.getMinZoom() ?? 1;
      const maxZ = map.getMaxZoom() ?? 20;
      const targetZoom = Math.min(maxZ, Math.max(minZ, map.getZoom() + deltaZoom));

      const rect = container.getBoundingClientRect();
      const point = L.point(e.clientX - rect.left, e.clientY - rect.top);
      const latLng = map.containerPointToLatLng(point);
      map.setZoomAround(latLng, targetZoom, { animate: false });
    };

    container.addEventListener('wheel', handleWheel, { capture: true, passive: false });
    return () => {
      container.removeEventListener('wheel', handleWheel, { capture: true } as EventListenerOptions);
    };
  }, [map, ctrlStep]);

  return null;
};
