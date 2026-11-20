import {getMessagesHandler,sendMessageHandler} from '@server/modules/assistant/assistant.controller';
import {withRequestMetrics} from '@server/infrastructure/request-metrics';
export const GET=withRequestMetrics('/api/assistant/conversations/[id]/messages',getMessagesHandler);
export const POST=withRequestMetrics('/api/assistant/conversations/[id]/messages',sendMessageHandler);
