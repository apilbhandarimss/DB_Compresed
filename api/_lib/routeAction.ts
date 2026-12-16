import type { ApiRequest } from './http.ts';

export function resolveRouteAction(
  req: ApiRequest,
  group: 'auth' | 'github' | 'session' | 'bank',
): string {
  const slug = req.query?.['slug'];
  if (Array.isArray(slug) && slug.length > 0) {
    return String(slug[0] || '').trim();
  }
  if (typeof slug === 'string' && slug.trim()) {
    return slug.trim().split('/')[0] || '';
  }

  try {
    const pathname = new URL(req.url || '/', 'http://localhost').pathname;
    const marker = `/${group}/`;
    const idx = pathname.indexOf(marker);
    if (idx !== -1) {
      const rest = pathname.slice(idx + marker.length).replace(/^\/+|\/+$/g, '');
      return rest.split('/')[0] || '';
    }
  } catch {
    // Ignore malformed URL fallback
  }
  return '';
}
