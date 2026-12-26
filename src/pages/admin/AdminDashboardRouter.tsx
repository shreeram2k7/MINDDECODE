import React from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { AdminLayout, type AdminSectionKey } from './AdminLayout';

const VALID_SECTIONS: AdminSectionKey[] = [
  'overview',
  'participants',
  'questions',
  'monitoring',
  'rounds',
  'evaluation',
  'leaderboard',
  'notifications',
  'audit',
  'settings'
];

export const AdminDashboardRouter: React.FC = () => {
  const { section } = useParams<{ section?: string }>();
  const navigate = useNavigate();

  const activeSection: AdminSectionKey = VALID_SECTIONS.includes(section as AdminSectionKey)
    ? (section as AdminSectionKey)
    : 'overview';

  return (
    <AdminLayout
      activeSection={activeSection}
      onSelectSection={(next) => navigate(`/admin/${next}`)}
    />
  );
};
