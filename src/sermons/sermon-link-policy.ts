/** Mirrored in Web/Backend: URL parsing only. Never fetch, evaluate or import pasted content. */
export const RECORDING_URL_ERROR = 'Paste a valid public HTTPS recording link, not embed code.';
const managedPath = /^\/api\/(?:backend|v1)\/media\/files\/[a-zA-Z0-9_-]+$/;
const forbidden = /[<>"'`\\\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/;

export function normalizeRecordingUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 4096 || forbidden.test(value)) return;
  const text = value.trim();
  if (!text || /\s/.test(text) || /%(?![a-fA-F0-9]{2})/.test(text)) return;
  // Reject encoded/double-encoded markup and control characters, without stripping
  // anything or rewriting signed URLs into a different target.
  let decoded = text;
  for (let i = 0; i < 4; i++) {
    if (forbidden.test(decoded)) return;
    if (!/%[a-fA-F0-9]{2}/.test(decoded)) break;
    try {
      decoded = decodeURIComponent(decoded);
    } catch {
      return;
    }
  }
  if (forbidden.test(decoded)) return;
  if (managedPath.test(text)) return text.replace('/api/v1/', '/api/backend/');
  if (!/^https?:\/\//i.test(text)) return;
  try {
    const url = new URL(text);
    if (url.username || url.password) return;
    // Existing private recordings remain readable through our tenant-checked route.
    if (managedPath.test(url.pathname) && !url.search && !url.hash)
      return url.pathname.replace('/api/v1/', '/api/backend/');
    if (url.port) return;
    if (url.protocol !== 'https:') return;
    const host = url.hostname;
    if (
      host.length > 253 ||
      !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z](?:[a-z0-9-]*[a-z0-9])?$/i.test(host)
    )
      return;
    if (/(?:^|\.)(localhost|local|internal|intranet|lan|home|onion|test|invalid)$/i.test(host))
      return;
    const provider = host.replace(/^www\./, ''),
      path = url.pathname;
    if (['youtube.com', 'm.youtube.com', 'youtube-nocookie.com', 'youtu.be'].includes(provider)) {
      const id =
        provider === 'youtu.be'
          ? path.slice(1)
          : (url.searchParams.get('v') ?? path.match(/^\/(?:embed|shorts|live)\/([^/]+)\/?$/)?.[1]);
      if (!id || !/^[\w-]{11}$/.test(id)) return;
    }
    if (
      ['vimeo.com', 'player.vimeo.com'].includes(provider) &&
      !/^\/(?:video\/)?\d+(?:\/[a-f0-9]+)?\/?$/i.test(path)
    )
      return;
    if (
      provider === 'open.spotify.com' &&
      !/^\/(?:intl-[a-z-]+\/)?(?:embed\/)?(?:episode|show|track|album|playlist)\/[a-zA-Z0-9]{22}\/?$/.test(
        path,
      )
    )
      return;
    if (
      ['soundcloud.com', 'api.soundcloud.com'].includes(provider) &&
      !/^\/[\w-]+\/[\w-]+(?:\/[\w-]+)?\/?$/.test(path)
    )
      return;
    if (
      ['podcasts.apple.com', 'embed.podcasts.apple.com'].includes(provider) &&
      !/^\/[a-z]{2}\/podcast\/(?:[^/]+\/)?id\d+\/?$/.test(path)
    )
      return;
    if (provider === 'mixcloud.com' && !/^\/[\w-]+\/[\w-]+\/?$/.test(path)) return;
    if (
      ['loom.com', 'useloom.com'].includes(provider) &&
      !/^\/(?:share|embed)\/[a-f0-9]{32}\/?$/i.test(path)
    )
      return;
    if (
      /^(?:[a-z0-9-]+\.)?wistia\.(?:com|net)$/.test(provider) &&
      !/^\/(?:medias|embed\/iframe)\/[a-z0-9]{10}\/?$/.test(path)
    )
      return;
    return url.href;
  } catch {
    return;
  }
}
