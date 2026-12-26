import React from 'react';
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  Clock,
  Layers,
  Users
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from 'recharts';
import type { EvaluationRecord, ParticipantRow, RoundRecord } from '../../../types/database';
import type { AdminSectionKey } from '../AdminLayout';

interface Props {
  rounds: RoundRecord[];
  participants: ParticipantRow[];
  evaluations: EvaluationRecord[];
  onNavigate: (section: AdminSectionKey) => void;
}

export const DashboardOverviewSection: React.FC<Props> = ({
  rounds,
  participants,
  evaluations,
  onNavigate
}) => {
  const totalParticipants = participants.length;
  const activeParticipants = participants.filter((p) => p.live_status?.is_online).length;

  const roundIdByNum = new Map<number, string>();
  rounds.forEach((r) => roundIdByNum.set(r.round_number, r.id));

  const countInRound = (num: number) => {
    const rid = roundIdByNum.get(num);
    if (!rid) return 0;
    return participants.filter((p) =>
      p.progress?.some((pr) => pr.round_id === rid && pr.started_at !== null)
    ).length;
  };

  const r1Count = countInRound(1);
  const r2Count = countInRound(2);
  const r3Count = countInRound(3);

  const completedParticipants = participants.filter((p) => {
    const r3Id = roundIdByNum.get(3);
    return (
      p.progress?.some((pr) => pr.round_id === r3Id && pr.status === 'completed') ||
      p.live_status?.activity_status === 'round_completed'
    );
  }).length;

  const waitingApproval = participants.filter(
    (p) =>
      p.live_status?.activity_status === 'waiting_approval' ||
      p.progress?.some((pr) => pr.status === 'waiting_approval')
  ).length;

  const expiredParticipants = participants.filter((p) =>
    p.progress?.some((pr) => pr.status === 'expired')
  ).length;

  const statCards = [
    {
      label: 'Total Registered',
      value: totalParticipants,
      icon: <Users className="w-5 h-5 text-blue-600" />,
      bg: 'bg-blue-50',
      action: () => onNavigate('participants')
    },
    {
      label: 'Currently Active',
      value: activeParticipants,
      icon: <Activity className="w-5 h-5 text-emerald-600" />,
      bg: 'bg-emerald-50',
      action: () => onNavigate('monitoring')
    },
    {
      label: 'Completed',
      value: completedParticipants,
      icon: <CheckCircle2 className="w-5 h-5 text-purple-600" />,
      bg: 'bg-purple-50',
      action: () => onNavigate('leaderboard')
    },
    {
      label: 'Round 1 Participants',
      value: r1Count,
      icon: <Layers className="w-5 h-5 text-cyan-600" />,
      bg: 'bg-cyan-50',
      action: () => onNavigate('rounds')
    },
    {
      label: 'Round 2 Participants',
      value: r2Count,
      icon: <Layers className="w-5 h-5 text-indigo-600" />,
      bg: 'bg-indigo-50',
      action: () => onNavigate('rounds')
    },
    {
      label: 'Round 3 Participants',
      value: r3Count,
      icon: <Layers className="w-5 h-5 text-violet-600" />,
      bg: 'bg-violet-50',
      action: () => onNavigate('rounds')
    },
    {
      label: 'Waiting for Approval',
      value: waitingApproval,
      icon: <Clock className="w-5 h-5 text-amber-600" />,
      bg: 'bg-amber-50',
      action: () => onNavigate('rounds')
    },
    {
      label: 'Time Expired',
      value: expiredParticipants,
      icon: <AlertCircle className="w-5 h-5 text-rose-600" />,
      bg: 'bg-rose-50',
      action: () => onNavigate('monitoring')
    }
  ];

  const roundParticipationData = [
    { round: 'Round 1', participants: r1Count },
    { round: 'Round 2', participants: r2Count },
    { round: 'Round 3', participants: r3Count }
  ];

  const statusTotals = {
    'In Progress': 0,
    Completed: 0,
    Expired: 0,
    'Waiting/Locked': 0
  };
  participants.forEach((p) => {
    const latest = p.progress?.find((pr) => pr.status === 'in_progress')
      ? 'In Progress'
      : p.progress?.some((pr) => pr.status === 'completed')
        ? 'Completed'
        : p.progress?.some((pr) => pr.status === 'expired')
          ? 'Expired'
          : 'Waiting/Locked';
    statusTotals[latest] += 1;
  });

  const completionPieData = Object.entries(statusTotals).map(([name, value]) => ({ name, value }));
  const PIE_COLORS = ['#06b6d4', '#10b981', '#f43f5e', '#94a3b8'];

  const activityBuckets = [
    {
      status: 'Viewing',
      count: participants.filter((p) => p.live_status?.activity_status === 'viewing_questions')
        .length
    },
    {
      status: 'Online',
      count: participants.filter((p) => p.live_status?.activity_status === 'online_active').length
    },
    {
      status: 'Inactive',
      count: participants.filter((p) => p.live_status?.activity_status === 'inactive').length
    },
    {
      status: 'Offline',
      count: participants.filter(
        (p) => !p.live_status || p.live_status.activity_status === 'offline'
      ).length
    }
  ];

  // Final result distribution buckets (0-25%, 25-50%, 50-75%, 75-100%)
  const pctBuckets = [
    { range: '0-25%', count: 0 },
    { range: '26-50%', count: 0 },
    { range: '51-75%', count: 0 },
    { range: '76-100%', count: 0 }
  ];
  const marksByParticipant = new Map<string, { obtained: number; max: number }>();
  evaluations.forEach((ev) => {
    const prev = marksByParticipant.get(ev.participant_id) ?? { obtained: 0, max: 0 };
    marksByParticipant.set(ev.participant_id, {
      obtained: prev.obtained + Number(ev.marks_obtained),
      max: prev.max + Number(ev.max_marks)
    });
  });
  marksByParticipant.forEach(({ obtained, max }) => {
    if (max <= 0) return;
    const pct = (obtained / max) * 100;
    if (pct <= 25) pctBuckets[0].count += 1;
    else if (pct <= 50) pctBuckets[1].count += 1;
    else if (pct <= 75) pctBuckets[2].count += 1;
    else pctBuckets[3].count += 1;
  });

  return (
    <div className="space-y-6">
      {/* KPI Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        {statCards.map((card) => (
          <button
            key={card.label}
            type="button"
            onClick={card.action}
            className="text-left rounded-2xl bg-white border border-slate-200 p-5 shadow-sm hover:shadow-md hover:border-blue-300 transition-all flex items-center justify-between"
          >
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                {card.label}
              </p>
              <p className="text-2xl font-extrabold text-navy-900 mt-1">{card.value}</p>
            </div>
            <div className={`p-3 rounded-xl ${card.bg}`}>{card.icon}</div>
          </button>
        ))}
      </div>

      {/* Charts Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="rounded-2xl bg-white border border-slate-200 p-5 shadow-sm">
          <h3 className="text-sm font-bold text-navy-900 mb-4">Round-Wise Participation</h3>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={roundParticipationData}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="round" tick={{ fontSize: 12 }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 12 }} />
                <Tooltip />
                <Bar dataKey="participants" fill="#0284c7" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="rounded-2xl bg-white border border-slate-200 p-5 shadow-sm">
          <h3 className="text-sm font-bold text-navy-900 mb-4">Completion Statistics</h3>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={completionPieData}
                  dataKey="value"
                  nameKey="name"
                  cx="50%"
                  cy="50%"
                  outerRadius={85}
                  label
                >
                  {completionPieData.map((_, idx) => (
                    <Cell key={idx} fill={PIE_COLORS[idx % PIE_COLORS.length]} />
                  ))}
                </Pie>
                <Tooltip />
              </PieChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="rounded-2xl bg-white border border-slate-200 p-5 shadow-sm">
          <h3 className="text-sm font-bold text-navy-900 mb-4">Live Participant Activity</h3>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={activityBuckets}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="status" tick={{ fontSize: 12 }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 12 }} />
                <Tooltip />
                <Bar dataKey="count" fill="#7c3aed" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="rounded-2xl bg-white border border-slate-200 p-5 shadow-sm">
          <h3 className="text-sm font-bold text-navy-900 mb-4">Evaluated Result Distribution</h3>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={pctBuckets}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="range" tick={{ fontSize: 12 }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 12 }} />
                <Tooltip />
                <Bar dataKey="count" fill="#0f172a" radius={[6, 6, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>
    </div>
  );
};
