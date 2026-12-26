import React, { useState } from 'react';
import { Bell, CheckCheck, Trash2 } from 'lucide-react';
import { useToast } from '../../../components/ToastProvider';
import {
  clearReadNotifications,
  markAllNotificationsRead,
  markNotificationRead
} from '../../../services/adminService';
import type { AdminNotificationRecord } from '../../../types/database';

interface Props {
  notifications: AdminNotificationRecord[];
  onRefresh: () => Promise<void>;
}

export const NotificationsSection: React.FC<Props> = ({ notifications, onRefresh }) => {
  const { notify } = useToast();
  const [filter, setFilter] = useState<'all' | 'unread'>('all');

  const visible =
    filter === 'unread' ? notifications.filter((n) => !n.is_read) : notifications;

  const unreadCount = notifications.filter((n) => !n.is_read).length;

  return (
    <div className="space-y-5">
      <div className="rounded-2xl bg-white border border-slate-200 p-4 shadow-sm flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setFilter('all')}
            className={`px-3.5 py-2 rounded-xl text-xs font-bold border ${
              filter === 'all'
                ? 'bg-navy-900 text-white border-navy-900'
                : 'bg-slate-50 text-slate-600 border-slate-200'
            }`}
          >
            All ({notifications.length})
          </button>
          <button
            type="button"
            onClick={() => setFilter('unread')}
            className={`px-3.5 py-2 rounded-xl text-xs font-bold border ${
              filter === 'unread'
                ? 'bg-navy-900 text-white border-navy-900'
                : 'bg-slate-50 text-slate-600 border-slate-200'
            }`}
          >
            Unread ({unreadCount})
          </button>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={unreadCount === 0}
            onClick={() =>
              void markAllNotificationsRead()
                .then(onRefresh)
                .catch((err) => notify('error', 'Failed', (err as Error).message))
            }
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 text-xs font-semibold disabled:opacity-50"
          >
            <CheckCheck className="w-3.5 h-3.5" /> Mark All Read
          </button>

          <button
            type="button"
            onClick={() =>
              void clearReadNotifications()
                .then(() => {
                  notify('info', 'Cleared Read Notifications');
                  return onRefresh();
                })
                .catch((err) => notify('error', 'Failed', (err as Error).message))
            }
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold"
          >
            <Trash2 className="w-3.5 h-3.5" /> Clear Old Read
          </button>
        </div>
      </div>

      <div className="rounded-2xl bg-white border border-slate-200 shadow-sm divide-y divide-slate-100">
        {visible.length === 0 ? (
          <div className="p-10 text-center space-y-2 text-slate-500">
            <Bell className="w-7 h-7 mx-auto text-slate-300" />
            <p className="text-sm font-medium">No notifications to display.</p>
          </div>
        ) : (
          visible.map((n) => (
            <div
              key={n.id}
              className={`p-4 flex items-start justify-between gap-4 ${
                n.is_read ? 'bg-white' : 'bg-blue-50/50'
              }`}
            >
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`px-2 py-0.5 rounded-md text-[10px] font-bold uppercase ${
                      n.event_type === 'tab_switch' ||
                      n.event_type === 'timer_expired' ||
                      n.event_type === 'malpractice_auto_finish'
                        ? 'bg-rose-100 text-rose-700'
                        : n.event_type === 'round_approval_requested'
                          ? 'bg-amber-100 text-amber-800'
                          : 'bg-blue-100 text-blue-800'
                    }`}
                  >
                    {n.event_type.replace(/_/g, ' ')}
                  </span>
                  <span className="text-xs font-bold text-navy-900">
                    {n.participant_name} ({n.register_number})
                  </span>
                  {n.round_number && (
                    <span className="text-xs text-slate-500">• Round {n.round_number}</span>
                  )}
                </div>
                <p className="text-sm text-slate-700">{n.message}</p>
                <p className="text-[11px] font-mono text-slate-400">
                  {new Date(n.created_at).toLocaleString()}
                </p>
              </div>

              {!n.is_read && (
                <button
                  type="button"
                  onClick={() =>
                    void markNotificationRead(n.id)
                      .then(onRefresh)
                      .catch((err) => notify('error', 'Failed', (err as Error).message))
                  }
                  className="shrink-0 px-3 py-1.5 rounded-lg border border-blue-200 text-blue-700 hover:bg-blue-50 text-xs font-semibold"
                >
                  Mark Read
                </button>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
};
