import { fail } from './common.js';

// These checks classify a URL; they deliberately never download user-provided
// URLs. The browser's image/video elements are the only media consumers.
const IMAGE_PATH = /\.(?:png|jpe?g|webp|gif)$/i;
const VIDEO_PATH = /\.(?:mp4|webm)$/i;
const IMAGE_CDNS = new Set([
  'images.unsplash.com', 'images.pexels.com', 'avatars.githubusercontent.com',
  'i.imgur.com', 'cdn.discordapp.com', 'media.discordapp.net',
  'media.giphy.com', 'i.giphy.com', 'media0.giphy.com', 'media1.giphy.com',
  'media2.giphy.com', 'media3.giphy.com', 'media4.giphy.com', 'media.tenor.com', 'c.tenor.com'
]);
const YOUTUBE_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtube-nocookie.com', 'www.youtube-nocookie.com']);

export function validatePublicUrl(value, name = 'Media') {
  if (typeof value !== 'string' || value.length > 2048 || /[\u0000-\u0020\u007f\\]/.test(value))
    fail(400, 'invalid_media_url', `${name} needs an HTTPS URL without spaces, control characters, or backslashes (maximum 2,048 characters).`);
  let url;
  try { url = new URL(value); } catch { fail(400, 'invalid_media_url', `${name} needs a valid HTTPS URL.`); }
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  // Reject all literal addresses, including WHATWG-normalized decimal/hex IPv4,
  // IPv6, loopback and link-local addresses. A DNS name is required. There is no
  // server-side DNS lookup or fetch, so this is not an SSRF proxy.
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      !host.includes('.') || host.includes(':') || /^\d+(?:\.\d+){3}$/.test(host) ||
      host.split('.').some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
      /(?:^|\.)(?:localhost|local|internal|lan|home|test|invalid|onion)$/.test(host) ||
      /%(?:0[0-9a-f]|1[0-9a-f]|7f)/i.test(value))
    fail(400, 'invalid_media_url', `${name} must use a public HTTPS hostname without a port or sign-in credentials.`);
  url.hostname = host;
  url.hash = '';
  return url;
}

export function validatePublicImageUrl(value, { optional = true, name = 'Image' } = {}) {
  if (optional && (value == null || value === '')) return '';
  const url = validatePublicUrl(value, name);
  // Extensionless URLs are supported only on common image CDNs. Never accept
  // an SVG or a video file simply because it is hosted on an image CDN.
  if (/\.(?:svg|svgz|html?|xhtml|xml|js|mjs|mp4|webm)$/i.test(url.pathname) ||
      (!IMAGE_PATH.test(url.pathname) && !IMAGE_CDNS.has(url.hostname)))
    fail(400, 'invalid_image_url', `${name} needs a direct PNG, JPEG, WebP, or GIF image URL.`);
  return url.href;
}

function youtubeVideo(url) {
  let id = '';
  if (url.hostname === 'youtu.be' || url.hostname === 'www.youtu.be') {
    const match = url.pathname.match(/^\/([A-Za-z0-9_-]{11})\/?$/);
    id = match?.[1] || '';
  } else if (YOUTUBE_HOSTS.has(url.hostname)) {
    if (url.pathname === '/watch') id = url.searchParams.get('v') || '';
    else id = url.pathname.match(/^\/(?:embed|shorts|live)\/([A-Za-z0-9_-]{11})\/?$/)?.[1] || '';
  }
  if (!/^[A-Za-z0-9_-]{11}$/.test(id)) return null;
  // Construct the player URL from a validated ID. Caller-supplied parameters,
  // iframe HTML, origins, autoplay settings, and redirect URLs are discarded.
  return { kind: 'youtube', url: `https://www.youtube.com/watch?v=${id}`, embedUrl: `https://www.youtube-nocookie.com/embed/${id}` };
}

function vimeoVideo(url) {
  let match;
  if (url.hostname === 'vimeo.com' || url.hostname === 'www.vimeo.com')
    match = url.pathname.match(/^\/(\d{1,12})(?:\/([A-Za-z0-9]{6,64}))?\/?$/);
  else if (url.hostname === 'player.vimeo.com')
    match = url.pathname.match(/^\/video\/(\d{1,12})\/?$/);
  if (!match || !/[1-9]/.test(match[1])) return null;
  const id = match[1];
  const hash = match[2] || url.searchParams.get('h') || '';
  if (hash && !/^[A-Za-z0-9]{6,64}$/.test(hash)) return null;
  return {
    kind: 'vimeo', url: `https://vimeo.com/${id}${hash ? `/${hash}` : ''}`,
    embedUrl: `https://player.vimeo.com/video/${id}${hash ? `?h=${hash}` : ''}`
  };
}

export function validateMedia(input) {
  if (input?.kind === 'upload') {
    if (typeof input.attachmentId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.attachmentId)) fail(400, 'invalid_upload', 'Choose an uploaded image or GIF.');
    return { kind: 'upload', attachmentId: input.attachmentId };
  }
  if (input == null) return null;
  if (typeof input !== 'object' || Array.isArray(input) || !['gif', 'video', 'image'].includes(input.kind))
    fail(400, 'invalid_media', 'Choose a GIF, video, or image attachment.');
  const url = validatePublicUrl(input.url);
  if (input.kind === 'video') {
    const player = youtubeVideo(url) || vimeoVideo(url);
    if (player) return player;
    if (VIDEO_PATH.test(url.pathname)) return { kind: 'video', url: url.href };
    fail(400, 'invalid_video', 'Use a YouTube or Vimeo video link, or a direct HTTPS MP4/WebM URL.');
  }
  if (input.kind === 'gif') {
    if (!/\.gif$/i.test(url.pathname))
      fail(400, 'invalid_gif', 'Use a direct HTTPS GIF URL ending in .gif, rather than a GIF website page.');
    return { kind: 'gif', url: url.href };
  }
  return { kind: 'image', url: validatePublicImageUrl(url.href, { optional: false }) };
}
