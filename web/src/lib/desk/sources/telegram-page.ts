/**
 * Parser for Telegram's anonymous channel preview (`t.me/s/<channel>`).
 * Pure: HTML in, posts out. Derived from `research-v2.ts` `scrapeTelegram`.
 */

export interface TelegramPost {
  id: number;
  /** ISO instant the channel published this message. */
  publishedAt: string;
  /** Message body with line breaks kept; empty for media-only posts. */
  text: string;
  /** Present when the message is a forward. `url` is absent for hidden sources. */
  forwardedFrom: { name: string; url: string | null } | null;
}

export interface TelegramPage {
  posts: TelegramPost[];
  /** Message blocks that had an id but no readable publication time. */
  unreadable: number;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function htmlToText(html: string): string {
  return html
    .replace(/<br\s*\/?>/giu, '\n')
    .replace(/<[^>]*>/gu, '')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/giu, (whole, entity: string) => {
      if (entity[0] !== '#') return ENTITIES[entity.toLowerCase()] ?? whole;
      const code = entity[1].toLowerCase() === 'x' ? Number.parseInt(entity.slice(2), 16) : Number(entity.slice(1));
      return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    })
    .trim();
}

/** Inner HTML of the `<div>` whose opening tag starts at `from`, honouring nested divs. */
function divContent(html: string, from: number): string {
  const open = html.indexOf('>', from) + 1;
  const tags = /<(\/?)div\b[^>]*>/giu;
  tags.lastIndex = open;
  let depth = 1;
  for (let match = tags.exec(html); match; match = tags.exec(html)) {
    depth += match[1] ? -1 : 1;
    if (depth === 0) return html.slice(open, match.index);
  }
  return html.slice(open);
}

function messageText(block: string): string {
  // `js-message_text` is the body; quoted replies use `js-message_reply_text`.
  const match = /<div class="tgme_widget_message_text js-message_text"/u.exec(block);
  return match ? htmlToText(divContent(block, match.index)) : '';
}

function forwardOrigin(block: string): TelegramPost['forwardedFrom'] {
  const match = /<div class="tgme_widget_message_forwarded_from\b/u.exec(block);
  if (!match) return null;
  const header = divContent(block, match.index);
  const url = /class="tgme_widget_message_forwarded_from_name"[^>]*href="([^"]+)"/u.exec(header)?.[1] ?? null;
  return { name: htmlToText(header).replace(/^Forwarded from\s*/iu, ''), url };
}

export function parseTelegramPage(html: string, channel: string): TelegramPage {
  const posts: TelegramPost[] = [];
  let unreadable = 0;
  for (const block of html.split(/(?=<div class="tgme_widget_message_wrap\b)/u)) {
    const post = /data-post="([^"/]+)\/(\d+)"/u.exec(block);
    if (!post || post[1].toLowerCase() !== channel.toLowerCase() || /\bservice_message\b/u.test(block)) continue;
    const time = /class="tgme_widget_message_date"[^>]*>\s*<time[^>]*datetime="([^"]+)"/u.exec(block)?.[1];
    if (!time || !Number.isFinite(Date.parse(time))) {
      unreadable += 1;
      continue;
    }
    posts.push({
      id: Number(post[2]),
      publishedAt: new Date(time).toISOString(),
      text: messageText(block),
      forwardedFrom: forwardOrigin(block),
    });
  }
  return { posts, unreadable };
}
