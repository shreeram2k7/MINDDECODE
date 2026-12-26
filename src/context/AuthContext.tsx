import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { getSupabaseClient, isSupabaseConfigured } from '../lib/supabase';
import {
  clearParticipantSessionLocally,
  loadParticipantSessionLocally,
  loginParticipant,
  logoutParticipant,
  restoreParticipantSession
} from '../services/participantService';
import { getCurrentAdmin, signInAdmin, signOutAdmin } from '../services/adminService';
import type { AdminRecord, ParticipantSession } from '../types/database';

interface AuthContextValue {
  participantSession: ParticipantSession | null;
  admin: AdminRecord | null;
  authLoading: boolean;
  participantAuthError: string | null;
  loginAsParticipant: (
    fullName: string,
    registerNumber: string,
    collegeName?: string
  ) => Promise<ParticipantSession>;
  logoutAsParticipant: () => Promise<void>;
  loginAsAdmin: (email: string, password: string) => Promise<AdminRecord>;
  logoutAsAdmin: () => Promise<void>;
  refreshAdmin: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue>({
  participantSession: null,
  admin: null,
  authLoading: true,
  participantAuthError: null,
  loginAsParticipant: async () => {
    throw new Error('AuthProvider not mounted');
  },
  logoutAsParticipant: async () => {},
  loginAsAdmin: async () => {
    throw new Error('AuthProvider not mounted');
  },
  logoutAsAdmin: async () => {},
  refreshAdmin: async () => {}
});

export const useAuth = () => useContext(AuthContext);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [participantSession, setParticipantSession] = useState<ParticipantSession | null>(null);
  const [admin, setAdmin] = useState<AdminRecord | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [participantAuthError, setParticipantAuthError] = useState<string | null>(null);

  const refreshAdmin = useCallback(async () => {
    if (!isSupabaseConfigured) return;
    try {
      const current = await getCurrentAdmin();
      setAdmin(current);
    } catch {
      setAdmin(null);
    }
  }, []);

  useEffect(() => {
    let active = true;
    async function bootstrap() {
      if (!isSupabaseConfigured) {
        if (active) setAuthLoading(false);
        return;
      }

      try {
        const stored = loadParticipantSessionLocally();
        if (stored) {
          try {
            const restored = await restoreParticipantSession();
            if (active) setParticipantSession(restored);
          } catch (err) {
            clearParticipantSessionLocally();
            if (active) {
              setParticipantSession(null);
              setParticipantAuthError((err as Error).message);
            }
          }
        }

        const currentAdmin = await getCurrentAdmin();
        if (active) setAdmin(currentAdmin);
      } finally {
        if (active) setAuthLoading(false);
      }
    }

    void bootstrap();

    if (!isSupabaseConfigured) return;

    const supabase = getSupabaseClient();
    const {
      data: { subscription }
    } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!session) {
        setAdmin(null);
      } else {
        void refreshAdmin();
      }
    });

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, [refreshAdmin]);

  const loginAsParticipant = useCallback(
    async (fullName: string, registerNumber: string, collegeName?: string) => {
      setParticipantAuthError(null);
      // Ensure any stale admin state doesn't mix with participant session
      const session = await loginParticipant(fullName, registerNumber, collegeName ?? '');
      setParticipantSession(session);
      return session;
    },
    []
  );

  const logoutAsParticipant = useCallback(async () => {
    if (participantSession) {
      await logoutParticipant(participantSession);
    }
    setParticipantSession(null);
  }, [participantSession]);

  const loginAsAdmin = useCallback(async (email: string, password: string) => {
    const adminRecord = await signInAdmin(email, password);
    setAdmin(adminRecord);
    return adminRecord;
  }, []);

  const logoutAsAdmin = useCallback(async () => {
    await signOutAdmin();
    setAdmin(null);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        participantSession,
        admin,
        authLoading,
        participantAuthError,
        loginAsParticipant,
        logoutAsParticipant,
        loginAsAdmin,
        logoutAsAdmin,
        refreshAdmin
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};
