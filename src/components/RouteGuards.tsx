import React from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';

export const ParticipantRouteGuard: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { participantSession, authLoading } = useAuth();

  if (authLoading) {
    return (
      <div className="min-h-screen bg-navy-950 flex items-center justify-center">
        <div className="w-8 h-8 border-4 border-cyan-400 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (!participantSession) {
    return <Navigate to="/login" replace />;
  }

  return <>{children}</>;
};

export const AdminRouteGuard: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { admin, authLoading } = useAuth();

  if (authLoading) {
    return (
      <div className="min-h-screen bg-slate-100 flex items-center justify-center">
        <div className="w-8 h-8 border-4 border-blue-600 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (!admin) {
    return <Navigate to="/admin/login" replace />;
  }

  return <>{children}</>;
};
