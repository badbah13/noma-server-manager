import { NomaError, type NotificationType } from '@noma/shared';

/** Posts a message to a Discord webhook. The URL is supplied by the caller from encrypted storage. */
export async function postDiscordWebhook(webhookUrl: string, content: string): Promise<void> {
  let res: Response;
  try {
    res = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'NomaServerManager/1.0' },
      body: JSON.stringify({ content: content.slice(0, 1900), username: 'Noma Server Manager', allowed_mentions: { parse: [] } }),
      signal: AbortSignal.timeout(8000),
    });
  } catch (e) {
    throw new NomaError('DISCORD_FAILED', 'Could not reach Discord. Check your internet connection.', {
      details: e instanceof Error ? e.message : String(e),
    });
  }
  if (res.status === 429) {
    throw new NomaError('DISCORD_FAILED', 'Discord is rate limiting this webhook. Try again in a moment.');
  }
  if (!res.ok) {
    throw new NomaError('DISCORD_FAILED', `Discord rejected the message (HTTP ${res.status}).`, {
      hint: 'Check that the webhook URL is still valid in your Discord server settings.',
    });
  }
}

const DISCORD_EVENTS: ReadonlySet<NotificationType> = new Set<NotificationType>([
  'crash',
  'started',
  'stopped',
  'backup',
  'player_join',
  'update_available',
]);

export function shouldSendDiscord(type: NotificationType): boolean {
  return DISCORD_EVENTS.has(type);
}

export function formatDiscordMessage(type: NotificationType, title: string, body: string, serverName?: string): string {
  const icon: Record<NotificationType, string> = {
    crash: ':red_circle:',
    backup: ':floppy_disk:',
    started: ':green_circle:',
    stopped: ':white_circle:',
    player_join: ':bust_in_silhouette:',
    disk_low: ':warning:',
    update_available: ':arrow_up:',
    schedule: ':clock1:',
  };
  const prefix = icon[type] ?? ':information_source:';
  const server = serverName ? `**${serverName}**` : '';
  return `${prefix} ${server ? `${server}: ` : ''}${title}${body ? `\n${body}` : ''}`;
}
