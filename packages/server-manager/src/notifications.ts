import type { NotificationRecord, NotificationType } from '@noma/shared';
import { generateId } from '@noma/shared';
import type { AppLogger } from './logger';
import { postDiscordWebhook, formatDiscordMessage, shouldSendDiscord } from './discord';

export interface NotificationStore {
  insertNotification(record: NotificationRecord): void;
  getSettings(): import('@noma/shared').AppSettings;
}

export interface NotifyInput {
  type: NotificationType;
  title: string;
  body?: string;
  serverId?: string | null;
  serverName?: string;
  /** Force the Discord webhook even when the notification toggle is off (used by "Test Webhook"). */
  forceDiscord?: boolean;
}

export interface NotificationSink {
  onNotification(record: NotificationRecord): void;
  onDiscordError(message: string): void;
}

/**
 * Creates in-app notifications and forwards them to Discord. Each notification type can be
 * switched off in Settings; disabled types are not stored and not sent anywhere.
 */
export class NotificationService {
  private readonly store: NotificationStore;
  private readonly logger: AppLogger;
  private readonly sink: NotificationSink;
  private readonly getWebhook: () => string | null;

  constructor(deps: { store: NotificationStore; logger: AppLogger; sink: NotificationSink; getWebhook: () => string | null }) {
    this.store = deps.store;
    this.logger = deps.logger;
    this.sink = deps.sink;
    this.getWebhook = deps.getWebhook;
  }

  notify(input: NotifyInput): NotificationRecord | null {
    const settings = this.store.getSettings();
    if (!settings.notifications[input.type]) return null;
    const record: NotificationRecord = {
      id: generateId('ntf_'),
      serverId: input.serverId ?? null,
      type: input.type,
      title: input.title,
      body: input.body ?? '',
      read: false,
      createdAt: new Date().toISOString(),
    };
    this.store.insertNotification(record);
    this.sink.onNotification(record);
    this.logger.info('notify', `${input.type}: ${input.title}`);
    const webhook = this.getWebhook();
    if (webhook && shouldSendDiscord(input.type)) {
      void postDiscordWebhook(webhook, formatDiscordMessage(input.type, input.title, input.body ?? '', input.serverName))
        .catch((e) => {
          this.logger.warn('discord', `Webhook failed: ${e instanceof Error ? e.message : String(e)}`);
          this.sink.onDiscordError(e instanceof Error ? e.message : String(e));
        });
    }
    return record;
  }

  /** Sends a direct message to the webhook without creating an in-app notification. */
  async sendDiscordDirect(webhook: string, content: string): Promise<void> {
    await postDiscordWebhook(webhook, content);
  }
}
