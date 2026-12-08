/**
 * Minimal RSS 2.0 reader for podcast feeds (SoundOn / Firstory). Only episode
 * metadata is read here; the description and show notes are ignored.
 */

export interface PodcastFeedItem {
  guid: string;
  title: string;
  /** Public episode page. */
  link: string | null;
  publishedAt: string;
  audioUrl: string;
  /** `<itunes:episode>`, else the number in `EP123`, else null. */
  episode: number | null;
  durationSeconds: number | null;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decode(value: string): string {
  const cdata = /^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/u.exec(value);
  if (cdata) return cdata[1].trim();
  return value
    .replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/giu, (whole, dec, hex, name) => {
      if (dec) return String.fromCodePoint(Number(dec));
      if (hex) return String.fromCodePoint(Number.parseInt(hex, 16));
      return ENTITIES[name.toLowerCase()] ?? whole;
    })
    .trim();
}

function tag(item: string, name: string): string | null {
  const match = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'u').exec(item);
  return match ? decode(match[1]) : null;
}

function attribute(element: string, name: string): string | null {
  const match = new RegExp(`\\s${name}="([^"]*)"`, 'u').exec(element);
  return match ? decode(match[1]) : null;
}

function durationOf(value: string | null): number | null {
  if (!value) return null;
  const parts = value.split(':').map(Number);
  if (parts.some((part) => !Number.isFinite(part))) return null;
  return parts.reduce((total, part) => total * 60 + part, 0);
}

export interface ParsedPodcastFeed {
  items: PodcastFeedItem[];
  /** `<item>` blocks missing a guid, date or audio enclosure. */
  unreadable: number;
}

export function parsePodcastFeed(xml: string): ParsedPodcastFeed {
  if (!/<rss[\s>]/u.test(xml) || !/<channel[\s>]/u.test(xml)) throw new Error('feed_not_rss');
  const items: PodcastFeedItem[] = [];
  let unreadable = 0;
  for (const match of xml.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gu)) {
    // Drop show notes first so nothing inside them is read as a tag.
    const item = match[1].replace(/<(description|content:encoded|itunes:summary)(?:\s[^>]*)?>[\s\S]*?<\/\1>/gu, '');
    const guid = tag(item, 'guid');
    const title = tag(item, 'title') ?? '';
    const published = Date.parse(tag(item, 'pubDate') ?? '');
    const enclosure = /<enclosure\s[^>]*>/u.exec(item)?.[0];
    const audioUrl = enclosure ? attribute(enclosure, 'url') : null;
    if (!guid || !Number.isFinite(published) || !audioUrl || !/^https:\/\//u.test(audioUrl)) {
      unreadable += 1;
      continue;
    }
    const numbered = Number(tag(item, 'itunes:episode'));
    const fromTitle = /\bEP\s?(\d{1,5})\b/iu.exec(title)?.[1];
    items.push({
      guid,
      title,
      link: tag(item, 'link'),
      publishedAt: new Date(published).toISOString(),
      audioUrl,
      episode: Number.isInteger(numbered) && numbered > 0 ? numbered : fromTitle ? Number(fromTitle) : null,
      durationSeconds: durationOf(tag(item, 'itunes:duration')),
    });
  }
  return { items, unreadable };
}
