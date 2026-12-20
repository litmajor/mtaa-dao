import { EventEmitter } from 'events';
import TelegramBot from 'node-telegram-bot-api';
import { EmailService } from './services/emailService';
import { db } from './db';
import { type notifications } from '../shared/schema';
import type { InferSelectModel } from 'drizzle-orm';
import { storage } from './storage';

interface PaymentNotification {
  type: 'payment_pending' | 'payment_success' | 'payment_failed' | 'payment_retry';
  amount: number;
  currency: string;
  transactionId: string;
  errorMessage?: string;
}

interface SystemNotification {
  userId: string;
  type: string;
  title: string;
  message: string;
  priority?: 'low' | 'medium' | 'high' | 'urgent';
  metadata?: Record<string, any>;
  persist?: boolean;
  coalesceKey?: string;
  coalesceWindowMs?: number;
}

interface NotificationChannel {
  sms?: boolean;
  email?: boolean;
  push?: boolean;
  webhook?: string;
}

// Define TelegramUser interface for clarity
interface TelegramUser {
  chatId: string;
  userId: string;
}

// Define the type for a notification record from the database
type NotificationRecord = InferSelectModel<typeof notifications>;

class NotificationService extends EventEmitter {

  // Compatibility method for recurringPaymentService
  async sendNotification(
    userId: string,
    notification: Omit<SystemNotification, 'userId'> | SystemNotification
  ) {
    return this.createNotification({ ...notification, userId });
  }

  // Alias for sendNotification
  async send(notification: SystemNotification) {
    return this.createNotification(notification);
  }

  private subscribers = new Map<string, NotificationChannel>();
  private telegramBot: TelegramBot | null = null;
  private userTelegramMap = new Map<string, TelegramUser>();
  private coalescedNotificationKeys = new Map<string, number>();

  constructor() {
    super();

    // Initialize Telegram bot if token is provided
    const ttoken = process.env.TELEGRAM_BOT_TOKEN?.trim();
    const tokenPattern = /^\d+:[A-Za-z0-9_-]+$/;
    if (ttoken) {
      if (!tokenPattern.test(ttoken)) {
        console.warn('TELEGRAM_BOT_TOKEN appears invalid; skipping Telegram initialization');
      } else {
        try {
          this.telegramBot = new TelegramBot(ttoken, { polling: true });

          // Quick validation: ensure the token is accepted by Telegram API
          this.telegramBot.getMe().then((me) => {
            console.log('Telegram bot initialized as', (me as any).username || (me as any).id);
          }).catch((err) => {
            console.error('Telegram bot validation failed; disabling Telegram integration', err?.response?.statusCode ?? err?.message ?? err);
            try { this.telegramBot?.stopPolling(); } catch (e) {}
            this.telegramBot = null;
          });

          this.setupTelegramHandlers();
        } catch (err) {
          console.error('Failed to initialize Telegram bot:', err);
          this.telegramBot = null;
        }
      }
    }
  }

  private setupTelegramHandlers(): void {
    if (!this.telegramBot) return;

    this.telegramBot.onText(/\/start/, async (msg) => {
      const chatId = msg.chat.id;
      const userId = msg.from?.id ? msg.from.id.toString() : undefined;
      if (!userId) {
        this.telegramBot?.sendMessage(chatId, 'Could not determine your Telegram user ID.');
        return;
      }
      // In a real app, you'd likely link a Telegram chat ID to your internal user ID
      // For now, we'll store it directly.
      this.userTelegramMap.set(userId, { chatId: chatId.toString(), userId: userId });
      this.telegramBot?.sendMessage(chatId, 'Welcome to the notification service! Your Telegram is now linked.');
    });

    this.telegramBot.on('message', async (msg) => {
      const chatId = msg.chat.id;
      const text = msg.text;

      // Basic command handling for linking user ID (replace with actual user authentication)
      if (text && text.startsWith('/link ')) {
        const internalUserId = text.split(' ')[1];
        if (internalUserId) {
          this.userTelegramMap.set(internalUserId, { chatId: chatId.toString(), userId: internalUserId });
          this.telegramBot?.sendMessage(chatId, `User ${internalUserId} linked to this chat.`);
        } else {
          this.telegramBot?.sendMessage(chatId, 'Please use the format /link <your_user_id>');
        }
        return;
      }

      // If it's not a command we recognize, and it's not a notification related message,
      // echo it back or handle as needed. For now, we'll just acknowledge.
      if (text && !text.startsWith('/')) {
        console.log(`Received message from Telegram chat ${chatId}: ${text}`);
        // Potentially store this message or trigger an action
      }
    });

    this.telegramBot.on('polling_error', (error: any) => {
      console.error('Telegram polling error:', error.code ?? '', error?.response?.statusCode ?? '', error?.message ?? error);
      const status = error?.response?.statusCode;
      // If token is invalid/unauthorized or resource not found, stop polling to avoid log spam
      if (status === 401 || status === 404 || error?.code === 'ETELEGRAM') {
        console.error('Unrecoverable Telegram polling error — stopping polling and disabling Telegram bot.');
        try { this.telegramBot?.stopPolling(); } catch (e) {}
        this.telegramBot = null;
      }
    });
  }

  private async sendTelegramNotification(userId: string, notification: SystemNotification): Promise<void> {
    let chatId = this.userTelegramMap.get(userId)?.chatId;

    if (!chatId) {
      try {
        const { pool } = await import('./db');
        const res = await pool.query(`SELECT telegram_chat_id FROM users WHERE id = $1 LIMIT 1`, [userId]);
        if (res.rows[0]?.telegram_chat_id) {
          chatId = String(res.rows[0].telegram_chat_id);
          this.userTelegramMap.set(userId, { chatId, userId });
        }
      } catch {
        // DB lookup fallback failed
      }
    }

    if (!chatId) {
      return;
    }

    const message = `*${notification.title}*\n${notification.message}`;
    try {
      if (this.telegramBot) {
        await this.telegramBot.sendMessage(chatId, message, { parse_mode: 'Markdown' });
      } else if (process.env.TELEGRAM_BOT_TOKEN) {
        const { sendTelegramMessage } = await import('./services/telegram');
        await sendTelegramMessage(chatId, `<b>${notification.title}</b>\n${notification.message}`);
      }
    } catch (error: any) {
      console.error(`Failed to send Telegram notification to user ${userId}:`, error.message);
      if (error.response && error.response.statusCode === 404) {
        this.userTelegramMap.delete(userId);
      }
    }
  }

  async createNotification(notification: SystemNotification): Promise<NotificationRecord | null> {
    try {
      const shouldPersist = notification.persist !== false;
      const coalesceKey = notification.coalesceKey;
      const windowMs = notification.coalesceWindowMs ?? 60000;

      if (coalesceKey) {
        const lastSeen = this.coalescedNotificationKeys.get(coalesceKey);
        const now = Date.now();
        if (lastSeen && now - lastSeen < windowMs) {
          return null;
        }
        this.coalescedNotificationKeys.set(coalesceKey, now);
      }

      let dbNotification: NotificationRecord | null = null;
      if (shouldPersist) {
        dbNotification = await storage.createNotification({
          userId: notification.userId,
          type: notification.type,
          title: notification.title,
          message: notification.message,
          priority: notification.priority || 'medium',
          metadata: notification.metadata || {},
        });
      }

      if (shouldPersist) {
        const preferences = await storage.getUserNotificationPreferences(notification.userId);

        if (preferences?.emailNotifications) {
          await this.sendEmailNotification(notification.userId, notification);
        }

        if (preferences?.pushNotifications) {
          await this.sendPushNotification(notification.userId, notification);
        }

        if ((preferences as any)?.telegramNotifications) {
          await this.sendTelegramNotification(notification.userId, notification);
        }
      }

      const payload = {
        ...(dbNotification ?? {}),
        id: dbNotification?.id ?? `ephemeral-${Date.now()}-${Math.random().toString(16).slice(2)}`,
        userId: notification.userId,
        type: notification.type,
        title: notification.title,
        message: notification.message,
        priority: notification.priority || 'medium',
        metadata: notification.metadata || {},
        ephemeral: !shouldPersist,
      };

      this.emit('notification_created', payload);

      console.log(`Notification created for user ${notification.userId}: ${notification.type}`);
      return shouldPersist ? dbNotification : (payload as NotificationRecord | null);
    } catch (error) {
      console.error('Failed to create notification:', error);
      return null;
    }
  }

  async sendPaymentNotification(recipient: string, notification: PaymentNotification): Promise<boolean> {
    try {
      const channel = this.subscribers.get(recipient) || { sms: true };

      // Send SMS notification
      if (channel.sms) {
        await this.sendSMS(recipient, this.formatSMSMessage(notification));
      }

      // Send email notification
      if (channel.email) {
        await this.sendEmail(recipient, this.formatEmailMessage(notification));
      }

      // Send push notification
      if (channel.push) {
        await this.sendPushNotification(recipient, {
          userId: recipient,
          type: notification.type,
          title: `Payment ${notification.type.replace('_', ' ')}`,
          message: `${notification.amount} ${notification.currency} - ${notification.transactionId}`,
          priority: 'medium',
          metadata: notification.errorMessage ? { errorMessage: notification.errorMessage } : {}
        });
      }

      // Send Telegram notification for payments if enabled
      // You would need to adjust preferences logic to include Telegram for payments
      // For now, assuming a user's preference to receive payment notifications via Telegram
      const userPreferences = await storage.getUserNotificationPreferences(recipient);
      if ((userPreferences as any)?.telegramNotifications) {
        await this.sendTelegramNotification(recipient, {
          userId: recipient,
          type: notification.type,
          title: `Payment ${notification.type.replace('_', ' ')}`,
          message: `Amount: ${notification.amount} ${notification.currency}\nTransaction ID: ${notification.transactionId}\n${notification.errorMessage ? `Error: ${notification.errorMessage}` : ''}`,
          priority: 'medium',
          metadata: notification.errorMessage ? { errorMessage: notification.errorMessage } : {}
        });
      }

      // Send webhook notification
      if (channel.webhook) {
        await this.sendWebhook(channel.webhook, notification);
      }

      // Emit real-time event
      this.emit('payment_notification', {
        recipient,
        notification,
        timestamp: new Date().toISOString()
      });

      console.log(`Payment notification sent to ${recipient}: ${notification.type}`);
      return true;
    } catch (error) {
      console.error('Failed to send payment notification:', error);
      return false;
    }
  }

  private async sendEmailNotification(userId: string, notification: SystemNotification): Promise<void> {
    try {
      const user = await storage.getUserById(userId);
      if (!user?.email) return;

      await EmailService.send({
        to: user.email,
        subject: notification.title,
        html: this.formatEmailTemplate(notification),
      });

      console.log(`Email notification sent to ${user.email}`);
    } catch (error) {
      console.error('Failed to send email notification:', error);
    }
  }

  private formatEmailTemplate(notification: SystemNotification): string {
    return `
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>${notification.title}</title>
        <style>
          body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; }
          .container { max-width: 600px; margin: 0 auto; padding: 20px; }
          .header { background: #4F46E5; color: white; padding: 20px; text-align: center; }
          .content { padding: 20px; background: #f9f9f9; }
          .footer { padding: 10px; text-align: center; font-size: 12px; color: #666; }
          .priority-high { border-left: 4px solid #ef4444; }
          .priority-urgent { border-left: 4px solid #dc2626; }
        </style>
      </head>
      <body>
        <div class="container">
          <div class="header">
            <h1>MtaaDAO Notification</h1>
          </div>
          <div class="content ${notification.priority === 'high' || notification.priority === 'urgent' ? `priority-${notification.priority}` : ''}">
            <h2>${notification.title}</h2>
            <p>${notification.message}</p>
            ${notification.metadata?.actionUrl ? `<p><a href="${notification.metadata.actionUrl}" style="background: #4F46E5; color: white; padding: 10px 20px; text-decoration: none; border-radius: 5px;">Take Action</a></p>` : ''}
          </div>
          <div class="footer">
            <p>This is an automated message from MtaaDAO. Please do not reply to this email.</p>
          </div>
        </div>
      </body>
      </html>
    `;
  }

  private async sendPushNotification(userId: string, notification: SystemNotification): Promise<void> {
    try {
      // TODO: Integrate with Firebase Cloud Messaging (FCM) or Apple Push Notification service (APNS)
      console.log(`Push notification sent to user ${userId}: ${notification.title}`);

      // Mock implementation - replace with actual push service
      const pushPayload = {
        title: notification.title,
        body: notification.message,
        icon: '/favicon.ico',
        badge: '/favicon.ico',
        data: {
          type: notification.type,
          userId: userId,
          metadata: notification.metadata
        }
      };

      // In a real implementation, you would send this to FCM/APNS
      console.log('Push payload:', pushPayload);
    } catch (error) {
      console.error('Failed to send push notification:', error);
    }
  }

  private formatSMSMessage(notification: PaymentNotification): string {
    switch (notification.type) {
      case 'payment_pending':
        return `Payment of ${notification.amount} ${notification.currency} is being processed. Transaction ID: ${notification.transactionId}`;
      case 'payment_success':
        return `Payment successful! ${notification.amount} ${notification.currency} received. Transaction ID: ${notification.transactionId}`;
      case 'payment_failed':
        return `Payment failed. ${notification.amount} ${notification.currency}. ${notification.errorMessage || 'Please try again.'}`;
      case 'payment_retry':
        return `Retrying payment of ${notification.amount} ${notification.currency}. Transaction ID: ${notification.transactionId}`;
      default:
        return `Payment update for transaction ${notification.transactionId}`;
    }
  }

  private formatEmailMessage(notification: PaymentNotification): { subject: string; body: string } {
    const subject = `Payment ${notification.type.replace('_', ' ')} - ${notification.transactionId}`;

    let body = `
      <h2>Payment Update</h2>
      <p><strong>Transaction ID:</strong> ${notification.transactionId}</p>
      <p><strong>Amount:</strong> ${notification.amount} ${notification.currency}</p>
      <p><strong>Status:</strong> ${notification.type.replace('_', ' ')}</p>
    `;

    if (notification.errorMessage) {
      body += `<p><strong>Error:</strong> ${notification.errorMessage}</p>`;
    }

    return { subject, body };
  }

  private formatPushMessage(notification: PaymentNotification): { title: string; body: string } {
    const title = `Payment ${notification.type.replace('_', ' ')}`;
    const body = `${notification.amount} ${notification.currency} - ${notification.transactionId}`;

    return { title, body };
  }

  private async sendSMS(phone: string, message: string): Promise<void> {
    // TODO: Integrate with SMS provider (Twilio, Africa's Talking, etc.)
    console.log(`SMS to ${phone}: ${message}`);

    // Mock SMS sending
    return new Promise((resolve) => {
      setTimeout(() => {
        console.log(`SMS sent successfully to ${phone}`);
        resolve();
      }, 100);
    });
  }

  private async sendEmail(email: string, message: { subject: string; body: string }): Promise<void> {
    try {
      await EmailService.send({
        to: email,
        subject: message.subject,
        html: message.body,
      });
      console.log(`Email sent successfully to ${email}`);
    } catch (error) {
      console.error(`Email failed for ${email}:`, error);
      throw error;
    }
  }

  private async sendWebhook(url: string, notification: PaymentNotification): Promise<void> {
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          type: 'payment_notification',
          data: notification,
          timestamp: new Date().toISOString()
        })
      });

      if (!response.ok) {
        throw new Error(`Webhook failed: ${response.status}`);
      }

      console.log(`Webhook sent successfully to ${url}`);
    } catch (error) {
      console.error(`Webhook failed for ${url}:`, error);
      throw error;
    }
  }

  subscribe(recipient: string, channels: NotificationChannel): void {
    this.subscribers.set(recipient, channels);
  }

  unsubscribe(recipient: string): void {
    this.subscribers.delete(recipient);
  }

  // Real-time payment status updates via WebSocket
  getPaymentStatusStream(transactionId: string): Promise<any> {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.removeAllListeners(`payment_${transactionId}`);
        reject(new Error('Payment status timeout'));
      }, 300000); // 5 minutes timeout

      this.once(`payment_${transactionId}`, (status) => {
        clearTimeout(timeout);
        resolve(status);
      });
    });
  }

  updatePaymentStatus(transactionId: string, status: any): void {
    this.emit(`payment_${transactionId}`, status);
  }

  // Bulk notification creation for announcements
  async createBulkNotifications(userIds: string[], notificationData: Omit<SystemNotification, 'userId'>): Promise<NotificationRecord[]> {
    const notifications: NotificationRecord[] = [];

    for (const userId of userIds) {
      const notification = await this.createNotification({
        ...notificationData,
        userId
      });
      if (notification) {
        notifications.push(notification);
      }
    }

    return notifications;
  }

  // Server-Sent Events endpoint for real-time notifications
  setupSSE(userId: string, res: any): void {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Cache-Control'
    });

    const heartbeat = setInterval(() => {
      res.write('data: {"type":"heartbeat"}\n\n');
    }, 30000);

    const notificationHandler = (notification: any) => {
      if (notification.userId === userId) {
        res.write(`data: ${JSON.stringify(notification)}\n\n`);
      }
    };

    this.on('notification_created', notificationHandler);

    res.on('close', () => {
      clearInterval(heartbeat);
      this.removeListener('notification_created', notificationHandler);
    });
  }
}

export const notificationService = new NotificationService();