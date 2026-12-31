const DEFAULT_ACCENT = { r: 29, g: 185, b: 84 };

export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

const colorCache = new Map<string, RgbColor>();

export function rgbToCss(color: RgbColor, alpha = 1): string {
  return `rgba(${color.r}, ${color.g}, ${color.b}, ${alpha})`;
}

export function extractAmbientColor(imageUrl: string | null | undefined): Promise<RgbColor> {
  if (!imageUrl) {
    return Promise.resolve(DEFAULT_ACCENT);
  }
  const cached = colorCache.get(imageUrl);
  if (cached) {
    return Promise.resolve(cached);
  }

  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const size = 24;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(DEFAULT_ACCENT);
          return;
        }
        ctx.drawImage(img, 0, 0, size, size);
        const pixels = ctx.getImageData(0, 0, size, size).data;

        let rSum = 0;
        let gSum = 0;
        let bSum = 0;
        let count = 0;

        for (let i = 0; i < pixels.length; i += 4) {
          const r = pixels[i];
          const g = pixels[i + 1];
          const b = pixels[i + 2];
          const a = pixels[i + 3];
          if (a < 180) continue;
          const max = Math.max(r, g, b);
          const min = Math.min(r, g, b);
          const sat = max === 0 ? 0 : (max - min) / max;
          const lum = (r * 0.299 + g * 0.587 + b * 0.114) / 255;
          if (lum < 0.12 || lum > 0.88) continue;
          const weight = 0.35 + sat * 1.4;
          rSum += r * weight;
          gSum += g * weight;
          bSum += b * weight;
          count += weight;
        }

        if (count === 0) {
          resolve(DEFAULT_ACCENT);
          return;
        }

        const result: RgbColor = {
          r: Math.min(255, Math.round(rSum / count)),
          g: Math.min(255, Math.round(gSum / count)),
          b: Math.min(255, Math.round(bSum / count)),
        };
        colorCache.set(imageUrl, result);
        resolve(result);
      } catch {
        resolve(DEFAULT_ACCENT);
      }
    };
    img.onerror = () => resolve(DEFAULT_ACCENT);
    img.src = imageUrl;
  });
}

export function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}
