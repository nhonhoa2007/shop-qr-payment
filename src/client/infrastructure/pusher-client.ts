import PusherClient, { type Channel } from 'pusher-js';

export const pusherClient = new PusherClient(
  process.env.NEXT_PUBLIC_PUSHER_KEY || '',
  {
    cluster: process.env.NEXT_PUBLIC_PUSHER_CLUSTER || 'ap1',
    authEndpoint: '/api/pusher/auth',
  }
);

const channelSubscriberCounts = new Map<string, number>();

export function subscribePusherChannel(channelName: string): Channel {
  const count = channelSubscriberCounts.get(channelName) ?? 0;
  channelSubscriberCounts.set(channelName, count + 1);
  return pusherClient.subscribe(channelName);
}

export function unsubscribePusherChannel(channelName: string): void {
  const count = channelSubscriberCounts.get(channelName) ?? 0;
  if (count <= 1) {
    channelSubscriberCounts.delete(channelName);
    pusherClient.unsubscribe(channelName);
    return;
  }
  channelSubscriberCounts.set(channelName, count - 1);
}
