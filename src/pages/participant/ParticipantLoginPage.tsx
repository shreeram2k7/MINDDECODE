import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, AlertCircle, Building2, Lock, ShieldCheck, Terminal, Trophy, User, Hash } from 'lucide-react';
import { BrandLogo } from '../../components/BrandLogo';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../components/ToastProvider';

export const ParticipantLoginPage: React.FC = () => {
  const { participantSession, participantAuthError, loginAsParticipant } = useAuth();
  const { notify } = useToast();
  const navigate = useNavigate();

  const [fullName, setFullName] = useState('');
  const [collegeName, setCollegeName] = useState('');
  const [registerNumber, setRegisterNumber] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(participantAuthError);

  useEffect(() => {
    if (participantSession) {
      navigate('/home', { replace: true });
    }
  }, [participantSession, navigate]);

  useEffect(() => {
    if (participantAuthError) {
      setErrorMsg(participantAuthError);
    }
  }, [participantAuthError]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    const cleanName = fullName.trim();
    const cleanCollege = collegeName.trim();
    const cleanReg = registerNumber.trim().toUpperCase();

    if (cleanName.length < 2) {
      setErrorMsg('Please enter your full name (at least 2 characters).');
      return;
    }

    if (cleanCollege.length < 2) {
      setErrorMsg('Please enter your college name (at least 2 characters).');
      return;
    }

    if (cleanReg.length < 2 || !/^[A-Z0-9\-_/]+$/.test(cleanReg)) {
      setErrorMsg('Please enter a valid register number (letters, numbers, -, _, / only).');
      return;
    }

    setSubmitting(true);
    try {
      const session = await loginAsParticipant(cleanName, cleanReg, cleanCollege);
      notify(
        'success',
        'Welcome to MIND DECODE',
        `Signed in as ${session.participant.full_name} (${session.participant.register_number})`
      );
      navigate('/home', { replace: true });
    } catch (err) {
      const msg = (err as Error).message || 'Unable to log in. Please verify your details.';
      setErrorMsg(msg);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-navy-950 text-slate-100 flex flex-col justify-between relative overflow-hidden">
      {/* Subtle circuit glow backdrop */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        <div className="absolute -top-40 -left-40 h-96 w-96 rounded-full bg-cyan-500/10 blur-3xl" />
        <div className="absolute -bottom-40 -right-40 h-96 w-96 rounded-full bg-purple-600/10 blur-3xl" />
      </div>

      <header className="relative z-10 w-full max-w-6xl mx-auto px-6 py-5 flex items-center justify-between">
        <BrandLogo variant="dark" size="md" />
        <div className="flex items-center gap-3">
          <Link
            to="/leaderboard"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-300 hover:text-cyan-300 px-3 py-2 rounded-lg border border-slate-800 hover:border-cyan-500/40 transition-colors"
          >
            <Trophy className="w-3.5 h-3.5 text-amber-400" />
            Public Leaderboard
          </Link>
          <Link
            to="/admin/login"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 hover:text-white px-3 py-2 rounded-lg border border-slate-800 hover:border-slate-700 transition-colors"
          >
            <Lock className="w-3.5 h-3.5" />
            Admin Portal
          </Link>
        </div>
      </header>

      <main className="relative z-10 flex-1 flex items-center justify-center px-4 py-8">
        <div className="w-full max-w-md">
          <div className="rounded-2xl border border-slate-800/90 bg-navy-900/90 backdrop-blur-xl p-8 shadow-2xl shadow-black/50">
            <div className="mb-7 text-center space-y-2">
              <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-cyan-500/10 border border-cyan-500/30 text-cyan-300 text-xs font-semibold tracking-wide">
                <Terminal className="w-3.5 h-3.5" />
                C, Java &amp; Python Output Prediction
              </div>
              <h1 className="text-2xl font-extrabold text-white tracking-tight">
                Welcome to Mind Decode
              </h1>
              <p className="text-sm text-slate-400">
                Enter your full name, college name, and official register number to begin the
                challenge.
              </p>
            </div>

            {errorMsg && (
              <div
                role="alert"
                className="mb-5 rounded-xl border border-rose-500/40 bg-rose-500/10 p-3.5 flex items-start gap-2.5 text-xs text-rose-200"
              >
                <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                <span>{errorMsg}</span>
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-4" noValidate>
              <div>
                <label
                  htmlFor="participant-full-name"
                  className="block text-xs font-semibold uppercase tracking-wider text-slate-300 mb-1.5"
                >
                  Full Name
                </label>
                <div className="relative">
                  <User className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    id="participant-full-name"
                    type="text"
                    required
                    autoComplete="name"
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="e.g., Arjun Kumar S"
                    className="w-full rounded-xl bg-slate-950/80 border border-slate-700/80 pl-10 pr-4 py-3 text-sm text-white placeholder-slate-500 focus:border-cyan-400 focus:ring-1 focus:ring-cyan-400 focus:outline-none transition-colors"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="participant-college-name"
                  className="block text-xs font-semibold uppercase tracking-wider text-slate-300 mb-1.5"
                >
                  College Name
                </label>
                <div className="relative">
                  <Building2 className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    id="participant-college-name"
                    type="text"
                    required
                    autoComplete="organization"
                    value={collegeName}
                    onChange={(e) => setCollegeName(e.target.value)}
                    placeholder="e.g., PSG College of Technology"
                    className="w-full rounded-xl bg-slate-950/80 border border-slate-700/80 pl-10 pr-4 py-3 text-sm text-white placeholder-slate-500 focus:border-cyan-400 focus:ring-1 focus:ring-cyan-400 focus:outline-none transition-colors"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="participant-register-number"
                  className="block text-xs font-semibold uppercase tracking-wider text-slate-300 mb-1.5"
                >
                  Register Number
                </label>
                <div className="relative">
                  <Hash className="w-4 h-4 text-slate-500 absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    id="participant-register-number"
                    type="text"
                    required
                    value={registerNumber}
                    onChange={(e) => setRegisterNumber(e.target.value.toUpperCase())}
                    placeholder="e.g., 22CSE045"
                    className="w-full rounded-xl bg-slate-950/80 border border-slate-700/80 pl-10 pr-4 py-3 text-sm text-white uppercase tracking-wide placeholder-slate-500 focus:border-cyan-400 focus:ring-1 focus:ring-cyan-400 focus:outline-none transition-colors"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full mt-2 inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-cyan-500 to-blue-600 hover:from-cyan-400 hover:to-blue-500 text-slate-950 font-bold text-sm py-3.5 px-5 shadow-lg shadow-cyan-500/20 transition-all disabled:opacity-60"
              >
                {submitting ? 'VERIFYING SESSION...' : 'START CHALLENGE'}
                <ArrowRight className="w-4 h-4" />
              </button>
            </form>

            <div className="mt-6 pt-5 border-t border-slate-800/80 flex items-start gap-2.5 text-xs text-slate-400">
              <ShieldCheck className="w-4 h-4 text-cyan-400 shrink-0 mt-0.5" />
              <p>
                Code prediction challenge mode. Type and save your predicted outputs securely on
                the platform. Tab switching and window focus changes are monitored.
              </p>
            </div>
          </div>
        </div>
      </main>

      <footer className="relative z-10 text-center py-4 text-xs text-slate-500">
        MIND DECODE • Three-Round C, Java &amp; Python Code Prediction Competition
      </footer>
    </div>
  );
};
