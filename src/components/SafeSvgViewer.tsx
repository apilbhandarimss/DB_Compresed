import { useEffect, useState } from 'react';

interface SafeSvgViewerProps {
  svg?: string;
  image?: string;
  alt: string;
}

const ALLOWED_IMAGE_DATA_URL = /^data:image\/(png|jpeg|jpg|webp|gif);base64,[a-zA-Z0-9+/=]+$/i;

function sanitizeSvgMarkup(rawSvg: string): string | null {
  const trimmed = rawSvg.trim();
  if (!trimmed.toLowerCase().startsWith('<svg')) {
    return null;
  }

  // Strip potentially active script/foreignObject/event-handler constructs
  const stripped = trimmed
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, '')
    .replace(/<foreignObject[\s\S]*?>[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript:/gi, '');

  return stripped;
}

function isSafeImageSrc(src: string): boolean {
  const trimmed = src.trim();
  if (ALLOWED_IMAGE_DATA_URL.test(trimmed)) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Renders embedded SVG markup inside a sandboxed Blob URL <img> tag rather than
 * injecting raw HTML into the DOM, blocking script execution by construction.
 */
export function SafeSvgViewer({ svg, image, alt }: SafeSvgViewerProps) {
  const [svgBlobUrl, setSvgBlobUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!svg) {
      setSvgBlobUrl(null);
      return;
    }
    const clean = sanitizeSvgMarkup(svg);
    if (!clean) {
      setSvgBlobUrl(null);
      return;
    }
    const blob = new Blob([clean], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    setSvgBlobUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [svg]);

  const safeImage = image && isSafeImageSrc(image) ? image : null;

  if (!svgBlobUrl && !safeImage) {
    return null;
  }

  return (
    <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50/70 p-3">
      {svgBlobUrl && (
        <img
          src={svgBlobUrl}
          alt={alt}
          referrerPolicy="no-referrer"
          className="max-h-56 w-auto max-w-full rounded object-contain"
        />
      )}
      {safeImage && (
        <img
          src={safeImage}
          alt={alt}
          referrerPolicy="no-referrer"
          className="mt-2 max-h-64 w-auto max-w-full rounded object-contain"
        />
      )}
    </div>
  );
}
