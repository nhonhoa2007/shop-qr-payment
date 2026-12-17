'use client';

import { useEffect } from 'react';
import {
  subscribePusherChannel,
  unsubscribePusherChannel,
} from '@client/infrastructure/pusher-client';
import { toast } from 'sonner';
import { useNotificationStore } from '@client/stores/notification-store';
import type { Notification } from '@shared/types';
import { formatVND } from '@shared/utils';

export function useNotifications(userId: string | undefined) {
  const { setUnreadCount, addNotification } = useNotificationStore();

  useEffect(() => {
    if (!userId) return;

    let cancelled = false;
    fetch('/api/notifications/count', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { count?: number } | null) => {
        if (!cancelled && typeof data?.count === 'number') {
          setUnreadCount(data.count);
        }
      })
      .catch(() => {
        // Ignore transient unread count fetch failures
      });

    const channelName = `private-user-${userId}`;
    const channel = subscribePusherChannel(channelName);

    const handleNewNotification = (data: Notification) => {
      setUnreadCount(data.unreadCount || 0);
      addNotification(data);

      toast(data.title, {
        description: data.message,
        duration: 5000,
      });
    };

    const handlePaymentSuccess = (data: {
      orderId?: string;
      topupCode?: string;
      type?: string;
      amount: number | string;
    }) => {
      if (data.type === 'TOPUP' || (data.topupCode && !data.orderId)) {
        toast.success('Nạp tiền vào ví thành công', {
          description: `Mã nạp ${data.topupCode ?? ''} — ${formatVND(data.amount)}`,
          duration: 6000,
        });
        return;
      }
      if (!data.orderId) return;
      toast.success('Thanh toán thành công', {
        description: `Đơn hàng ${data.orderId} — ${formatVND(data.amount)}`,
        duration: 8000,
      });
    };

    channel.bind('new-notification', handleNewNotification);
    channel.bind('payment-success', handlePaymentSuccess);

    return () => {
      cancelled = true;
      channel.unbind('new-notification', handleNewNotification);
      channel.unbind('payment-success', handlePaymentSuccess);
      unsubscribePusherChannel(channelName);
    };
  }, [userId, setUnreadCount, addNotification]);
}
