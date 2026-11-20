import { createCronJobHandler } from '@server/infrastructure/cron-handler';
import {
  processTelegramOutbox,
  type TelegramOutboxProcessResult,
} from '@server/modules/telegram/telegram-outbox.service';

type TelegramOutboxProcessor = () => Promise<TelegramOutboxProcessResult>;

export function createTelegramOutboxHandler(processor: TelegramOutboxProcessor = processTelegramOutbox) {
  return createCronJobHandler({ name: 'telegram-outbox', version: 1, run: processor },
    'Telegram outbox processing failed');
}

export const GET = createTelegramOutboxHandler();
export const POST = GET;
