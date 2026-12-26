import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { isSupabaseConfigured } from './lib/supabase';
import { AuthProvider } from './context/AuthContext';
import { ToastProvider } from './components/ToastProvider';
import { SupabaseSetupBanner } from './components/SupabaseSetupBanner';
import { AdminRouteGuard, ParticipantRouteGuard } from './components/RouteGuards';
import { ParticipantLoginPage } from './pages/participant/ParticipantLoginPage';
import { ParticipantHomePage } from './pages/participant/ParticipantHomePage';
import { QuestionDisplayPage } from './pages/participant/QuestionDisplayPage';
import { AdminLoginPage } from './pages/admin/AdminLoginPage';
import { AdminDashboardRouter } from './pages/admin/AdminDashboardRouter';
import { PublicLeaderboardPage } from './pages/PublicLeaderboardPage';

export const AppRoutes: React.FC = () => {
  return (
    <Routes>
      {/* Participant Routes */}
      <Route path="/login" element={<ParticipantLoginPage />} />
      <Route
        path="/home"
        element={
          <ParticipantRouteGuard>
            <ParticipantHomePage />
          </ParticipantRouteGuard>
        }
      />
      <Route
        path="/round/:roundNumber"
        element={
          <ParticipantRouteGuard>
            <QuestionDisplayPage />
          </ParticipantRouteGuard>
        }
      />

      {/* Public Leaderboard */}
      <Route path="/leaderboard" element={<PublicLeaderboardPage />} />

      {/* Admin Routes */}
      <Route path="/admin/login" element={<AdminLoginPage />} />
      <Route
        path="/admin"
        element={
          <AdminRouteGuard>
            <Navigate to="/admin/overview" replace />
          </AdminRouteGuard>
        }
      />
      <Route
        path="/admin/:section"
        element={
          <AdminRouteGuard>
            <AdminDashboardRouter />
          </AdminRouteGuard>
        }
      />

      {/* Default Fallback */}
      <Route path="/" element={<Navigate to="/login" replace />} />
      <Route path="*" element={<Navigate to="/login" replace />} />
    </Routes>
  );
};

export function App() {
  if (!isSupabaseConfigured) {
    return <SupabaseSetupBanner />;
  }

  return (
    <ToastProvider>
      <AuthProvider>
        <BrowserRouter>
          <AppRoutes />
        </BrowserRouter>
      </AuthProvider>
    </ToastProvider>
  );
}

export default App;
