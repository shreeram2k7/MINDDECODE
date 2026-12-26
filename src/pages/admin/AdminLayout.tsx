import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Award,
  Bell,
  ClipboardCheck,
  FileCode2,
  History,
  Layers,
  LayoutDashboard,
  LogOut,
  Menu,
  RefreshCw,
  Settings,
  Users,
  X
} from 'lucide-react';
import { BrandLogo } from '../../components/BrandLogo';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../components/ToastProvider';
import { getSupabaseClient, isSupabaseConfigured } from '../../lib/supabase';
import {
  fetchAllEvaluations,
  fetchAllParticipantsWithDetails,
  fetchNotifications,
  fetchRounds
} from '../../services/adminService';
import type {
  AdminNotificationRecord,
  EvaluationRecord,
  ParticipantRow,
  RoundRecord
} from '../../types/database';
import { DashboardOverviewSection } from './sections/DashboardOverviewSection';
import { ParticipantManagementSection } from './sections/ParticipantManagementSection';
import { QuestionManagementSection } from './sections/QuestionManagementSection';
import { LiveMonitoringSection } from './sections/LiveMonitoringSection';
import { RoundManagementSection } from './sections/RoundManagementSection';
import { ResultsEvaluationSection } from './sections/ResultsEvaluationSection';
import { LeaderboardSection } from './sections/LeaderboardSection';
import { NotificationsSection } from './sections/NotificationsSection';
import { AuditLogsSection } from './sections/AuditLogsSection';
import { SettingsSection } from './sections/SettingsSection';

export type AdminSectionKey =
  | 'overview'
  | 'participants'
  | 'questions'
  | 'monitoring'
  | 'rounds'
  | 'evaluation'
  | 'leaderboard'
  | 'notifications'
  | 'audit'
  | 'settings';

interface AdminLayoutProps {
  activeSection: AdminSectionKey;
  onSelectSection: (section: AdminSectionKey) => void;
}

export const AdminLayout: React.FC<AdminLayoutProps> = ({ activeSection, onSelectSection }) => {
  const { admin, logoutAsAdmin } = useAuth();
  const { notify } = useToast();

  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [rounds, setRounds] = useState<RoundRecord[]>([]);
  const [participants, setParticipants] = useState<ParticipantRow[]>([]);
  const [notifications, setNotifications] = useState<AdminNotificationRecord[]>([]);
  const [evaluations, setEvaluations] = useState<EvaluationRecord[]>([]);

  const refreshCoreData = useCallback(async () => {
    try {
      const [r, p, n, e] = await Promise.all([
        fetchRounds(),
        fetchAllParticipantsWithDetails(),
        fetchNotifications(),
        fetchAllEvaluations()
      ]);
      setRounds(r);
      setParticipants(p);
      setNotifications(n);
      setEvaluations(e);
    } catch (err) {
      notify('error', 'Sync Warning', (err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void refreshCoreData();
  }, [refreshCoreData]);

  // Realtime subscription for Live Monitoring, Notifications, Rounds, Results
  useEffect(() => {
    if (!isSupabaseConfigured) return;
    const supabase = getSupabaseClient();

    const channel = supabase
      .channel('admin-realtime-dashboard')
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'participant_live_status' },
        () => void refreshCoreData()
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'participant_round_progress' },
        () => void refreshCoreData()
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'round_permissions' },
        () => void refreshCoreData()
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'rounds' },
        () => void refreshCoreData()
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'participant_round_results' },
        () => void refreshCoreData()
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'participant_answer_submissions' },
        () => void refreshCoreData()
      )
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'notifications' },
        (payload) => {
          const item = payload.new as AdminNotificationRecord;
          if (item?.event_type === 'tab_switch') {
            notify('warning', 'Tab Switch Alert', item.message);
          }
          void refreshCoreData();
        }
      )
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'notifications' },
        () => void refreshCoreData()
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [refreshCoreData, notify]);

  const unreadCount = notifications.filter((n) => !n.is_read).length;

  const navItems: Array<{
    key: AdminSectionKey;
    label: string;
    icon: React.ReactNode;
    badge?: number;
  }> = [
    { key: 'overview', label: 'Dashboard Overview', icon: <LayoutDashboard className="w-4 h-4" /> },
    { key: 'participants', label: 'Participant Management', icon: <Users className="w-4 h-4" /> },
    { key: 'questions', label: 'Question Management', icon: <FileCode2 className="w-4 h-4" /> },
    { key: 'monitoring', label: 'Live Monitoring', icon: <Activity className="w-4 h-4" /> },
    { key: 'rounds', label: 'Round Management', icon: <Layers className="w-4 h-4" /> },
    { key: 'evaluation', label: 'Results Evaluation', icon: <ClipboardCheck className="w-4 h-4" /> },
    { key: 'leaderboard', label: 'Leaderboard', icon: <Award className="w-4 h-4" /> },
    {
      key: 'notifications',
      label: 'Notifications',
      icon: <Bell className="w-4 h-4" />,
      badge: unreadCount > 0 ? unreadCount : undefined
    },
    { key: 'audit', label: 'Audit Logs', icon: <History className="w-4 h-4" /> },
    { key: 'settings', label: 'Settings', icon: <Settings className="w-4 h-4" /> }
  ];

  const renderSection = () => {
    switch (activeSection) {
      case 'overview':
        return (
          <DashboardOverviewSection
            rounds={rounds}
            participants={participants}
            evaluations={evaluations}
            onNavigate={onSelectSection}
          />
        );
      case 'participants':
        return (
          <ParticipantManagementSection
            rounds={rounds}
            participants={participants}
            onRefresh={refreshCoreData}
          />
        );
      case 'questions':
        return <QuestionManagementSection rounds={rounds} onRefresh={refreshCoreData} />;
      case 'monitoring':
        return (
          <LiveMonitoringSection
            rounds={rounds}
            participants={participants}
            onRefresh={refreshCoreData}
          />
        );
      case 'rounds':
        return (
          <RoundManagementSection
            rounds={rounds}
            participants={participants}
            onRefresh={refreshCoreData}
          />
        );
      case 'evaluation':
        return (
          <ResultsEvaluationSection
            rounds={rounds}
            participants={participants}
            evaluations={evaluations}
            onRefresh={refreshCoreData}
          />
        );
      case 'leaderboard':
        return <LeaderboardSection rounds={rounds} />;
      case 'notifications':
        return (
          <NotificationsSection notifications={notifications} onRefresh={refreshCoreData} />
        );
      case 'audit':
        return <AuditLogsSection />;
      case 'settings':
        return <SettingsSection />;
    }
  };

  return (
    <div className="min-h-screen bg-slate-100 text-slate-900 flex">
      {/* Mobile Sidebar Backdrop */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-30 bg-slate-900/50 lg:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Sidebar */}
      <aside
        className={`fixed lg:sticky top-0 left-0 z-40 h-screen w-68 shrink-0 bg-navy-950 text-slate-100 flex flex-col border-r border-slate-800 transition-transform lg:translate-x-0 ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="px-5 py-5 border-b border-slate-800 flex items-center justify-between">
          <BrandLogo variant="dark" size="sm" />
          <button
            type="button"
            onClick={() => setSidebarOpen(false)}
            className="lg:hidden text-slate-400 hover:text-white"
            aria-label="Close sidebar"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-1">
          {navItems.map((item) => {
            const active = activeSection === item.key;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => {
                  onSelectSection(item.key);
                  setSidebarOpen(false);
                }}
                className={`w-full flex items-center justify-between px-3.5 py-2.5 rounded-xl text-sm font-medium transition-colors ${
                  active
                    ? 'bg-cyan-500/15 text-cyan-300 border border-cyan-500/30'
                    : 'text-slate-300 hover:bg-navy-800 hover:text-white border border-transparent'
                }`}
              >
                <span className="flex items-center gap-3">
                  {item.icon}
                  <span>{item.label}</span>
                </span>
                {item.badge !== undefined && (
                  <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-rose-500 text-white">
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-800 bg-navy-900/60 space-y-3">
          <div>
            <p className="text-xs font-bold text-white truncate">{admin?.full_name}</p>
            <p className="text-[11px] text-slate-400 truncate">{admin?.email}</p>
          </div>
          <button
            type="button"
            onClick={() => void logoutAsAdmin()}
            className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-slate-800 hover:bg-rose-600/20 hover:text-rose-300 border border-slate-700 py-2 text-xs font-semibold transition-colors"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign Out
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="sticky top-0 z-20 bg-white border-b border-slate-200 px-4 sm:px-6 py-3.5 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              className="lg:hidden p-2 rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50"
              aria-label="Open navigation"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div>
              <h1 className="text-base sm:text-lg font-bold text-navy-900">
                {navItems.find((i) => i.key === activeSection)?.label}
              </h1>
              <p className="text-xs text-slate-500 hidden sm:block">
                Real-time Competition Control &amp; Evaluation Center
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <span className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs font-semibold">
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
              Realtime Connected
            </span>

            <button
              type="button"
              onClick={() => onSelectSection('notifications')}
              className="relative p-2 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50"
              aria-label="Notifications"
            >
              <Bell className="w-4 h-4" />
              {unreadCount > 0 && (
                <span className="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-rose-600 text-white text-[10px] font-bold flex items-center justify-center">
                  {unreadCount > 9 ? '9+' : unreadCount}
                </span>
              )}
            </button>

            <button
              type="button"
              onClick={() => void refreshCoreData()}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Sync
            </button>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 max-w-7xl w-full mx-auto">
          {loading ? (
            <div className="h-64 flex items-center justify-center">
              <div className="w-8 h-8 border-4 border-blue-600 border-t-transparent rounded-full animate-spin" />
            </div>
          ) : (
            renderSection()
          )}
        </main>
      </div>
    </div>
  );
};
