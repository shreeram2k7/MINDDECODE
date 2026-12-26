import React, { useCallback, useEffect, useState } from 'react';
import { ExternalLink, Globe, Save, ShieldCheck } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useToast } from '../../../components/ToastProvider';
import {
  fetchLeaderboardSettings,
  updateLeaderboardSettings
} from '../../../services/adminService';
import type { LeaderboardSettingsRecord } from '../../../types/database';

export const SettingsSection: React.FC = () => {
  const { notify } = useToast();
  const [settings, setSettings] = useState<LeaderboardSettingsRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const loadSettings = useCallback(async () => {
    setLoading(true);
    try {
      const data = await fetchLeaderboardSettings();
      setSettings(data);
    } catch (err) {
      notify('error', 'Failed to Load Settings', (err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settings) return;
    setSaving(true);
    try {
      const updated = await updateLeaderboardSettings({
        public_leaderboard_enabled: settings.public_leaderboard_enabled,
        results_published: settings.results_published,
        competition_title: settings.competition_title,
        competition_subtitle: settings.competition_subtitle,
        kiosk_instructions_enabled: settings.kiosk_instructions_enabled
      });
      setSettings(updated);
      notify('success', 'Settings Updated', 'Competition & leaderboard settings saved.');
    } catch (err) {
      notify('error', 'Save Failed', (err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  if (loading || !settings) {
    return <div className="h-48 rounded-2xl bg-white border border-slate-200 animate-pulse" />;
  }

  return (
    <form
      onSubmit={handleSave}
      className="max-w-3xl rounded-2xl bg-white border border-slate-200 p-6 shadow-sm space-y-6"
    >
      <div className="flex items-center justify-between border-b border-slate-100 pb-4">
        <div>
          <h3 className="text-base font-bold text-navy-900">
            Public Leaderboard &amp; Competition Settings
          </h3>
          <p className="text-xs text-slate-500">
            Control public visibility of competition results and branding.
          </p>
        </div>
        <Link
          to="/leaderboard"
          target="_blank"
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-blue-50 text-blue-700 border border-blue-200 text-xs font-semibold"
        >
          <ExternalLink className="w-3.5 h-3.5" /> Open Public Leaderboard
        </Link>
      </div>

      <div className="space-y-4">
        <label className="flex items-start gap-3 p-4 rounded-xl border border-slate-200 hover:bg-slate-50 cursor-pointer">
          <input
            type="checkbox"
            checked={settings.public_leaderboard_enabled}
            onChange={(e) =>
              setSettings({ ...settings, public_leaderboard_enabled: e.target.checked })
            }
            className="mt-1 rounded border-slate-300 text-blue-600"
          />
          <div>
            <p className="text-sm font-bold text-navy-900 flex items-center gap-1.5">
              <Globe className="w-4 h-4 text-blue-600" /> Enable Public Leaderboard
            </p>
            <p className="text-xs text-slate-500 mt-0.5">
              Allows non-logged-in visitors to open the <code>/leaderboard</code> page.
            </p>
          </div>
        </label>

        <label className="flex items-start gap-3 p-4 rounded-xl border border-slate-200 hover:bg-slate-50 cursor-pointer">
          <input
            type="checkbox"
            checked={settings.results_published}
            onChange={(e) => setSettings({ ...settings, results_published: e.target.checked })}
            className="mt-1 rounded border-slate-300 text-blue-600"
          />
          <div>
            <p className="text-sm font-bold text-navy-900 flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-emerald-600" /> Publish Final Results
            </p>
            <p className="text-xs text-slate-500 mt-0.5">
              Only completely evaluated final standings are exposed publicly when both this and
              Public Leaderboard are enabled. Unpublished or incomplete results remain hidden.
            </p>
          </div>
        </label>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
          <div>
            <label className="block text-xs font-bold uppercase text-slate-600 mb-1">
              Competition Title
            </label>
            <input
              type="text"
              value={settings.competition_title}
              onChange={(e) => setSettings({ ...settings, competition_title: e.target.value })}
              className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-bold uppercase text-slate-600 mb-1">
              Subtitle
            </label>
            <input
              type="text"
              value={settings.competition_subtitle}
              onChange={(e) => setSettings({ ...settings, competition_subtitle: e.target.value })}
              className="w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm"
            />
          </div>
        </div>
      </div>

      <div className="pt-2 flex justify-end">
        <button
          type="submit"
          disabled={saving}
          className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-navy-900 hover:bg-navy-800 text-white text-sm font-bold disabled:opacity-60"
        >
          <Save className="w-4 h-4" />
          {saving ? 'Saving...' : 'Save Competition Settings'}
        </button>
      </div>
    </form>
  );
};
