import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ToastProvider } from '../components/ToastProvider';

const mockRpc = vi.fn();
const mockSignInWithPassword = vi.fn();
const mockGetUser = vi.fn();
const mockAdminRecordMaybeSingle = vi.fn();

const mockExecuteSourceCode = vi.fn();

vi.mock('../services/codeRunnerService', () => ({
  executeSourceCode: (...args: unknown[]) => mockExecuteSourceCode(...args)
}));

const mockUpdateEq = vi.fn().mockResolvedValue({ error: null });

const mockBroadcastCompetitionUpdate = vi.fn();

vi.mock('../lib/supabase', () => ({
  isSupabaseConfigured: true,
  formatSupabaseError: (err: unknown, fallback = 'Error') =>
    err instanceof Error ? err.message : fallback,
  broadcastCompetitionUpdate: (...args: unknown[]) => mockBroadcastCompetitionUpdate(...args),
  getSupabaseClient: () => ({
    rpc: mockRpc,
    auth: {
      signInWithPassword: mockSignInWithPassword,
      signOut: vi.fn(),
      getUser: mockGetUser,
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: vi.fn() } } })
    },
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            maybeSingle: mockAdminRecordMaybeSingle
          }),
          order: async () => ({ data: [], error: null })
        })
      }),
      update: () => ({
        eq: mockUpdateEq
      })
    }),
    channel: () => {
      const ch = {
        on: () => ch,
        subscribe: () => ch,
        send: async () => {}
      };
      return ch;
    },
    removeChannel: vi.fn()
  })
}));

import { AuthProvider } from '../context/AuthContext';
import { ParticipantLoginPage } from '../pages/participant/ParticipantLoginPage';
import { ParticipantHomePage } from '../pages/participant/ParticipantHomePage';
import { QuestionDisplayPage } from '../pages/participant/QuestionDisplayPage';
import { AdminRouteGuard, ParticipantRouteGuard } from '../components/RouteGuards';
import { AdminLoginPage } from '../pages/admin/AdminLoginPage';
import { PublicLeaderboardPage } from '../pages/PublicLeaderboardPage';
import { ResultsEvaluationSection } from '../pages/admin/sections/ResultsEvaluationSection';
import { RoundManagementSection } from '../pages/admin/sections/RoundManagementSection';
import { QuestionManagementSection } from '../pages/admin/sections/QuestionManagementSection';
import { exportLeaderboardToExcel, exportLeaderboardToPdf } from '../utils/exportResults';
import { saveParticipantAnswer } from '../services/participantService';

function renderAppAt(initialRoute: string) {
  return render(
    <ToastProvider>
      <AuthProvider>
        <MemoryRouter initialEntries={[initialRoute]}>
          <Routes>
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
            <Route path="/leaderboard" element={<PublicLeaderboardPage />} />
            <Route path="/admin/login" element={<AdminLoginPage />} />
            <Route
              path="/admin/overview"
              element={
                <AdminRouteGuard>
                  <div>Admin Console Content</div>
                </AdminRouteGuard>
              }
            />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </ToastProvider>
  );
}

describe('End-to-End Competition Workflows', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.sessionStorage.clear();
    window.localStorage.clear();
    mockGetUser.mockResolvedValue({ data: { user: null } });
    mockAdminRecordMaybeSingle.mockResolvedValue({ data: null, error: null });
  });

  it('validates participant login including college name, rejects invalid entries, and blocks admin routes', async () => {
    mockRpc.mockImplementation(async (fnName: string) => {
      if (fnName === 'participant_login') {
        return {
          data: {
            participant: {
              id: 'part-1',
              full_name: 'Arjun Kumar',
              register_number: '22CSE045',
              college_name: 'PSG College of Technology'
            },
            session_token: 'tok-123',
            server_now: new Date().toISOString()
          },
          error: null
        };
      }
      if (fnName === 'get_participant_portal_state') {
        return {
          data: {
            participant: {
              id: 'part-1',
              full_name: 'Arjun Kumar',
              register_number: '22CSE045',
              college_name: 'PSG College of Technology'
            },
            server_now: new Date().toISOString(),
            rounds: []
          },
          error: null
        };
      }
      return { data: {}, error: null };
    });

    renderAppAt('/login');

    const submitBtn = await screen.findByRole('button', { name: /START CHALLENGE/i });
    fireEvent.click(submitBtn);
    expect(await screen.findByText(/Please enter your full name/i)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Full Name/i), { target: { value: 'Arjun Kumar' } });
    fireEvent.click(submitBtn);
    expect(await screen.findByText(/Please enter your college name/i)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/College Name/i), {
      target: { value: 'PSG College of Technology' }
    });
    fireEvent.change(screen.getByLabelText(/Register Number/i), {
      target: { value: '22CSE045' }
    });
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(mockRpc).toHaveBeenCalledWith(
        'participant_login',
        expect.objectContaining({
          p_full_name: 'Arjun Kumar',
          p_register_number: '22CSE045',
          p_college_name: 'PSG College of Technology'
        })
      );
    });
    expect(await screen.findByText('PSG College of Technology')).toBeInTheDocument();

    renderAppAt('/admin/overview');
    expect(await screen.findByText(/Administrator Console/i)).toBeInTheDocument();
  });

  it('rejects invalid admin login credentials', async () => {
    mockSignInWithPassword.mockResolvedValueOnce({
      data: { user: null },
      error: new Error('Invalid login credentials')
    });

    renderAppAt('/admin/login');
    const emailInput = await screen.findByLabelText(/Admin Email/i);
    const passInput = screen.getByLabelText(/Password/i);
    fireEvent.change(emailInput, { target: { value: 'wrong@college.edu' } });
    fireEvent.change(passInput, { target: { value: 'badpass' } });
    fireEvent.click(screen.getByRole('button', { name: /SIGN IN TO ADMIN DASHBOARD/i }));

    expect(await screen.findByText(/Invalid login credentials/i)).toBeInTheDocument();
  });

  it('displays all 3 round cards and question display without online answer box or compiler', async () => {
    const fakeSession = {
      participant: {
        id: 'part-1',
        full_name: 'Arjun Kumar',
        register_number: '22CSE045'
      },
      session_token: 'tok-123',
      server_now: new Date().toISOString()
    };

    window.sessionStorage.setItem('mind_decode_participant_session', JSON.stringify(fakeSession));

    mockRpc.mockImplementation(async (fnName: string) => {
      if (fnName === 'participant_restore_session') {
        return { data: fakeSession, error: null };
      }
      if (fnName === 'get_participant_portal_state') {
        return {
          data: {
            participant: fakeSession.participant,
            server_now: new Date().toISOString(),
            rounds: [
              {
                round_id: 'r1',
                round_number: 1,
                name: 'ROUND 1 – BEGINNER',
                difficulty: 'BEGINNER',
                required_question_count: 5,
                published_question_count: 5,
                duration_minutes: 45,
                is_round_active: true,
                is_round_locked: false,
                is_round_paused: false,
                is_authorized: true,
                is_participant_locked: false,
                progress_status: 'in_progress',
                ui_status: 'In Progress',
                started_at: new Date().toISOString(),
                server_deadline: new Date(Date.now() + 45 * 60 * 1000).toISOString(),
                completed_at: null,
                expired_at: null,
                remaining_seconds: 2700,
                viewed_questions: [1],
                current_question_number: 1
              },
              {
                round_id: 'r2',
                round_number: 2,
                name: 'ROUND 2 – INTERMEDIATE',
                difficulty: 'INTERMEDIATE',
                required_question_count: 3,
                published_question_count: 3,
                duration_minutes: 30,
                is_round_active: false,
                is_round_locked: true,
                is_round_paused: false,
                is_authorized: false,
                is_participant_locked: false,
                progress_status: 'waiting_approval',
                ui_status: 'Waiting for Admin Approval',
                started_at: null,
                server_deadline: null,
                completed_at: null,
                expired_at: null,
                remaining_seconds: 1800,
                viewed_questions: [],
                current_question_number: 1
              },
              {
                round_id: 'r3',
                round_number: 3,
                name: 'ROUND 3 – ADVANCED',
                difficulty: 'ADVANCED',
                required_question_count: 3,
                published_question_count: 3,
                duration_minutes: 20,
                is_round_active: false,
                is_round_locked: true,
                is_round_paused: false,
                is_authorized: false,
                is_participant_locked: false,
                progress_status: 'waiting_approval',
                ui_status: 'Waiting for Admin Approval',
                started_at: null,
                server_deadline: null,
                completed_at: null,
                expired_at: null,
                remaining_seconds: 1200,
                viewed_questions: [],
                current_question_number: 1
              }
            ]
          },
          error: null
        };
      }
      if (fnName === 'get_round_questions') {
        return {
          data: {
            round: {
              id: 'r1',
              round_number: 1,
              name: 'ROUND 1 – BEGINNER',
              difficulty: 'BEGINNER',
              duration_minutes: 45,
              required_question_count: 20,
              is_paused: false
            },
            progress: {
              status: 'in_progress',
              started_at: new Date().toISOString(),
              server_deadline: new Date(Date.now() + 44 * 60 * 1000).toISOString(),
              viewed_questions: [1],
              current_question_number: 1,
              remaining_seconds: 2640
            },
            server_now: new Date().toISOString(),
            questions: [
              {
                id: 'q1',
                question_number: 1,
                title: 'Pre-Increment Trace',
                description: 'Predict exact output on paper.',
                code_content:
                  '#include <stdio.h>\nint main() {\n    int a = 5;\n    printf("%d", ++a);\n    return 0;\n}'
              },
              {
                id: 'q2',
                question_number: 2,
                title: 'Loop Trace',
                description: 'Predict loop output.',
                code_content: 'int main() { return 0; }'
              }
            ]
          },
          error: null
        };
      }
      if (fnName === 'get_participant_own_answers') {
        return {
          data: [
            {
              question_id: 'q1',
              question_number: 1,
              answer_text: '6',
              updated_at: new Date().toISOString()
            }
          ],
          error: null
        };
      }
      if (fnName === 'save_participant_answer') {
        return {
          data: {
            saved: true,
            question_id: 'q1',
            question_number: 1,
            updated_at: new Date().toISOString()
          },
          error: null
        };
      }
      if (fnName === 'record_monitoring_event') {
        return { data: { recorded: true, tab_switch_count: 1 }, error: null };
      }
      return { data: {}, error: null };
    });

    renderAppAt('/home');
    expect(await screen.findByText('ROUND 1 – BEGINNER')).toBeInTheDocument();
    expect(screen.getByText('ROUND 2 – INTERMEDIATE')).toBeInTheDocument();
    expect(screen.getByText('ROUND 3 – ADVANCED')).toBeInTheDocument();
    expect(screen.getByText('5 Questions')).toBeInTheDocument();
    expect(screen.getAllByText('3 Questions')).toHaveLength(2);

    renderAppAt('/round/1');
    expect(await screen.findByText('Pre-Increment Trace')).toBeInTheDocument();
    expect(screen.getByTestId('countdown-timer')).toBeInTheDocument();
    expect(screen.getByText(/printf\("%d", \+\+a\);/)).toBeInTheDocument();

    // Code is editable and Run Code button executes and shows output
    mockExecuteSourceCode.mockResolvedValueOnce({
      success: true,
      stdout: '6',
      stderr: '',
      exitCode: 0,
      runner: 'Local C Compiler',
      durationMs: 120
    });
    const runBtn = screen.getByRole('button', { name: /Run Code/i });
    fireEvent.click(runBtn);
    expect(await screen.findByTestId('execution-output-panel')).toBeInTheDocument();
    expect(await screen.findByText(/Local C Compiler/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Use Output as Answer/i })).toBeInTheDocument();

    // Confidential answer box restores saved answer and saves updated answer text
    const answerBox = await screen.findByLabelText(/Your Predicted Output/i);
    expect(answerBox).toHaveValue('6');
    fireEvent.change(answerBox, { target: { value: '6\n' } });
    fireEvent.click(screen.getByRole('button', { name: /Save Answer/i }));
    await waitFor(() => {
      expect(mockRpc).toHaveBeenCalledWith(
        'save_participant_answer',
        expect.objectContaining({
          p_participant_id: 'part-1',
          p_question_id: 'q1',
          p_answer_text: '6\n'
        })
      );
    });

    fireEvent(window, new Event('blur'));
    await waitFor(() => {
      expect(mockRpc).toHaveBeenCalledWith(
        'record_monitoring_event',
        expect.objectContaining({
          p_participant_id: 'part-1',
          p_event_type: 'window_blur'
        })
      );
    });
  });

  it('displays evaluated round result and total summary to the participant after completing a round', async () => {
    const fakeSession = {
      participant: {
        id: 'part-1',
        full_name: 'Arjun Kumar',
        register_number: '22CSE045'
      },
      session_token: 'tok-123',
      server_now: new Date().toISOString()
    };

    window.sessionStorage.setItem('mind_decode_participant_session', JSON.stringify(fakeSession));

    mockRpc.mockImplementation(async (fnName: string) => {
      if (fnName === 'participant_restore_session') {
        return { data: fakeSession, error: null };
      }
      if (fnName === 'get_participant_portal_state') {
        return {
          data: {
            participant: fakeSession.participant,
            server_now: new Date().toISOString(),
            rounds: [
              {
                round_id: 'r1',
                round_number: 1,
                name: 'ROUND 1 – BEGINNER',
                difficulty: 'BEGINNER',
                required_question_count: 5,
                published_question_count: 5,
                duration_minutes: 75,
                is_round_active: true,
                is_round_locked: false,
                is_round_paused: false,
                is_authorized: true,
                is_participant_locked: false,
                progress_status: 'completed',
                ui_status: 'Completed',
                started_at: new Date(Date.now() - 15 * 60 * 1000).toISOString(),
                server_deadline: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
                completed_at: new Date().toISOString(),
                expired_at: null,
                remaining_seconds: 3600,
                viewed_questions: [1, 2, 3],
                current_question_number: 3,
                result: {
                  marks_obtained: 80,
                  max_marks: 100,
                  percentage: 80,
                  remarks: 'Auto-evaluated on completion: 4 / 5 correct',
                  evaluated_at: new Date().toISOString()
                }
              },
              {
                round_id: 'r2',
                round_number: 2,
                name: 'ROUND 2 – INTERMEDIATE',
                difficulty: 'INTERMEDIATE',
                required_question_count: 3,
                published_question_count: 3,
                duration_minutes: 45,
                is_round_active: true,
                is_round_locked: false,
                is_round_paused: false,
                is_authorized: true,
                is_participant_locked: false,
                progress_status: 'completed',
                ui_status: 'Completed',
                started_at: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
                server_deadline: new Date(Date.now() + 35 * 60 * 1000).toISOString(),
                completed_at: new Date().toISOString(),
                expired_at: null,
                remaining_seconds: 2100,
                viewed_questions: [1, 2, 3],
                current_question_number: 3,
                result: {
                  marks_obtained: 100,
                  max_marks: 100,
                  percentage: 100,
                  remarks: 'Auto-evaluated on completion: 3 / 3 correct',
                  evaluated_at: new Date().toISOString()
                }
              },
              {
                round_id: 'r3',
                round_number: 3,
                name: 'ROUND 3 – ADVANCED',
                difficulty: 'ADVANCED',
                required_question_count: 3,
                published_question_count: 3,
                duration_minutes: 30,
                is_round_active: true,
                is_round_locked: false,
                is_round_paused: false,
                is_authorized: true,
                is_participant_locked: true,
                progress_status: 'expired',
                ui_status: 'Locked',
                started_at: new Date(Date.now() - 30 * 60 * 1000).toISOString(),
                server_deadline: new Date(Date.now() - 60 * 1000).toISOString(),
                completed_at: null,
                expired_at: new Date().toISOString(),
                remaining_seconds: 0,
                viewed_questions: [1, 2, 3],
                current_question_number: 3,
                result: {
                  marks_obtained: 66.67,
                  max_marks: 100,
                  percentage: 66.67,
                  remarks: 'Auto-evaluated on completion: 2 / 3 correct',
                  evaluated_at: new Date().toISOString()
                }
              }
            ]
          },
          error: null
        };
      }
      return { data: {}, error: null };
    });

    renderAppAt('/home');
    const allRoundsPanel = await screen.findByTestId('all-rounds-results-panel');
    expect(allRoundsPanel).toHaveTextContent('Your Marks');
    expect(screen.getByTestId('round-scorecard-1')).toHaveTextContent('80 / 100 Marks');
    expect(screen.getByTestId('round-scorecard-2')).toHaveTextContent('100 / 100 Marks');
    expect(screen.getByTestId('round-scorecard-3')).toHaveTextContent('66.67 / 100 Marks');

    const summaryBanner = screen.getByTestId('participant-score-summary');
    expect(summaryBanner).toHaveTextContent('246.67 / 300 Marks');

    const round1Result = screen.getByTestId('round-result-card-1');
    expect(round1Result).toHaveTextContent('Round 1 Marks');
    expect(round1Result).toHaveTextContent('80 / 100 Marks');
    expect(screen.getByTestId('round-result-card-2')).toHaveTextContent('100 / 100 Marks');
    expect(screen.getByTestId('round-result-card-3')).toHaveTextContent('66.67 / 100 Marks');
    expect(screen.getByText('Score Published: 80 / 100 Marks')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Leaderboard/i })).not.toBeInTheDocument();
  });

  it('gives 4 tab-switch warnings and auto-finishes exam on the 5th switch', async () => {
    const fakeSession = {
      participant: {
        id: 'part-1',
        full_name: 'Arjun Kumar',
        register_number: '22CSE045'
      },
      session_token: 'tok-123',
      server_now: new Date().toISOString()
    };

    window.sessionStorage.setItem('mind_decode_participant_session', JSON.stringify(fakeSession));

    let blurCount = 0;
    mockRpc.mockImplementation(async (fnName: string) => {
      if (fnName === 'participant_restore_session') return { data: fakeSession, error: null };
      if (fnName === 'get_participant_portal_state') {
        return {
          data: { participant: fakeSession.participant, server_now: new Date().toISOString(), rounds: [] },
          error: null
        };
      }
      if (fnName === 'get_participant_own_answers') return { data: [], error: null };
      if (fnName === 'get_round_questions') {
        return {
          data: {
            round: {
              id: 'r1',
              round_number: 1,
              name: 'ROUND 1 – BEGINNER',
              difficulty: 'BEGINNER',
              duration_minutes: 75,
              required_question_count: 5,
              is_paused: false
            },
            progress: {
              status: 'in_progress',
              started_at: new Date().toISOString(),
              server_deadline: new Date(Date.now() + 70 * 60 * 1000).toISOString(),
              viewed_questions: [1],
              current_question_number: 1,
              remaining_seconds: 4200
            },
            server_now: new Date().toISOString(),
            questions: [
              {
                id: 'q1',
                question_number: 1,
                title: 'Trace Q1',
                description: 'Predict output',
                code_content: 'int main(){ return 0; }'
              }
            ]
          },
          error: null
        };
      }
      if (fnName === 'record_monitoring_event') {
        blurCount += 1;
        return {
          data: {
            recorded: true,
            tab_switch_count: blurCount === 1 ? 4 : 5,
            round_tab_switches: blurCount === 1 ? 4 : 5,
            auto_finished: blurCount > 1
          },
          error: null
        };
      }
      return { data: {}, error: null };
    });

    renderAppAt('/round/1');
    expect(await screen.findByText('Trace Q1')).toBeInTheDocument();

    // 4th warning: still in exam, shows Warning 4 of 4
    fireEvent(window, new Event('blur'));
    expect(await screen.findByText(/Tab Switch Warning 4 of 4/i)).toBeInTheDocument();
    expect(screen.getByText('Trace Q1')).toBeInTheDocument();

    // Wait >1.5s deduplication window and trigger 5th switch -> auto-finishes
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3000);
    fireEvent(window, new Event('blur'));
    nowSpy.mockRestore();

    expect(
      await screen.findByText(/Exam Auto-Finished \(Exceeded 4 Tab-Switch Warnings\)/i)
    ).toBeInTheDocument();
    expect(await screen.findByText(/Competition Rounds/i)).toBeInTheDocument();
  });

  it('validates manual evaluation marks (rejects marks > max_marks) and runs 5-mark auto-grading', async () => {
    mockRpc.mockImplementation(async (fnName: string) => {
      if (fnName === 'admin_auto_evaluate_round') {
        return {
          data: {
            participant_id: 'p1',
            round_number: 1,
            correct_count: 4,
            total_questions: 5,
            marks_obtained: 20,
            max_marks: 25
          },
          error: null
        };
      }
      return { data: [], error: null };
    });
    render(
      <ToastProvider>
        <ResultsEvaluationSection
          rounds={[
            {
              id: 'r1',
              round_number: 1,
              name: 'ROUND 1 – BEGINNER',
              difficulty: 'BEGINNER',
              required_question_count: 20,
              duration_minutes: 45,
              is_active: true,
              is_locked: false,
              is_paused: false,
              paused_at: null,
              started_at: null,
              ended_at: null,
              updated_at: new Date().toISOString()
            }
          ]}
          participants={[
            {
              id: 'p1',
              full_name: 'Arjun Kumar',
              register_number: '22CSE045',
              is_active_session: false,
              disqualified: false,
              disqualification_reason: null,
              last_login_at: null,
              created_at: new Date().toISOString()
            }
          ]}
          evaluations={[]}
          onRefresh={async () => {}}
        />
      </ToastProvider>
    );

    const inputs = screen.getAllByRole('spinbutton');
    fireEvent.change(inputs[0], { target: { value: '25' } });
    fireEvent.change(inputs[1], { target: { value: '20' } });
    fireEvent.click(screen.getByRole('button', { name: /Save Evaluation/i }));

    expect(
      await screen.findByText(/Obtained marks cannot exceed maximum marks/i)
    ).toBeInTheDocument();
    expect(mockRpc).not.toHaveBeenCalledWith('admin_save_evaluation', expect.anything());

    fireEvent.click(screen.getByRole('button', { name: /Auto-Grade This Participant/i }));
    await waitFor(() => {
      expect(mockRpc).toHaveBeenCalledWith(
        'admin_auto_evaluate_round',
        expect.objectContaining({
          p_participant_id: 'p1',
          p_round_number: 1,
          p_marks_per_question: null
        })
      );
      expect(mockBroadcastCompetitionUpdate).toHaveBeenCalledWith(
        'results_updated',
        expect.objectContaining({ participant_id: 'p1', round_number: 1 })
      );
    });
  });

  it('hides unpublished results on public leaderboard when disabled', async () => {
    mockRpc.mockResolvedValue({
      data: {
        enabled: false,
        published: false,
        competition_title: 'MIND DECODE',
        competition_subtitle: 'CODE PREDICTION CHALLENGE',
        rows: []
      },
      error: null
    });

    renderAppAt('/leaderboard');
    expect(await screen.findByText(/Results Not Yet Published/i)).toBeInTheDocument();
  });

  it('triggers round management RPCs and Excel/PDF exports without errors', async () => {
    mockRpc.mockResolvedValue({ data: null, error: null });

    render(
      <ToastProvider>
        <RoundManagementSection
          rounds={[
            {
              id: 'r1',
              round_number: 1,
              name: 'ROUND 1 – BEGINNER',
              difficulty: 'BEGINNER',
              required_question_count: 20,
              duration_minutes: 45,
              is_active: true,
              is_locked: false,
              is_paused: false,
              paused_at: null,
              started_at: null,
              ended_at: null,
              updated_at: new Date().toISOString()
            }
          ]}
          participants={[]}
          onRefresh={async () => {}}
        />
      </ToastProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: /Pause/i }));
    await waitFor(() => {
      expect(mockRpc).toHaveBeenCalledWith(
        'admin_control_round',
        expect.objectContaining({
          p_round_number: 1,
          p_action: 'pause'
        })
      );
    });

    // Admin can edit round duration directly on the round card
    fireEvent.click(screen.getByRole('button', { name: /Edit Round 1 time/i }));
    const durationInput = screen.getByLabelText(/Edit Round 1 duration in minutes/i);
    fireEvent.change(durationInput, { target: { value: '60' } });
    fireEvent.click(screen.getByRole('button', { name: /Save Round 1 duration/i }));
    await waitFor(() => {
      expect(mockUpdateEq).toHaveBeenCalledWith('id', 'r1');
    });

    // Admin can edit round question count directly on the round card
    fireEvent.click(screen.getByRole('button', { name: /Edit Round 1 questions/i }));
    const qCountInput = screen.getByLabelText(/Edit Round 1 question count/i);
    fireEvent.change(qCountInput, { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: /Save Round 1 question count/i }));
    await waitFor(() => {
      expect(mockUpdateEq).toHaveBeenCalledWith('id', 'r1');
    });

    const sampleRows = [
      {
        rank: 1,
        full_name: 'Alice',
        register_number: '22CSE01',
        round1_marks: 20,
        round2_marks: 15,
        round3_marks: 10,
        total_marks: 45,
        max_marks: 45,
        percentage: 100,
        completion_time_seconds: 1800,
        is_evaluation_complete: true
      }
    ];
    expect(() => exportLeaderboardToExcel(sampleRows, 'test_export')).not.toThrow();
    expect(() => exportLeaderboardToPdf(sampleRows, 'test_export')).not.toThrow();
  });

  it('supports adding test cases and verifying PASSED / FAILED in Question Management', async () => {
    render(
      <ToastProvider>
        <QuestionManagementSection
          rounds={[
            {
              id: 'r1',
              round_number: 1,
              name: 'ROUND 1 – BEGINNER',
              difficulty: 'BEGINNER',
              required_question_count: 5,
              duration_minutes: 75,
              is_active: true,
              is_locked: false,
              is_paused: false,
              paused_at: null,
              started_at: null,
              ended_at: null,
              updated_at: new Date().toISOString()
            }
          ]}
          onRefresh={async () => {}}
        />
      </ToastProvider>
    );

    fireEvent.click(await screen.findByRole('button', { name: /Manual Entry/i }));
    expect(await screen.findByText(/^Test Case #1$/i)).toBeInTheDocument();

    const expInput = screen.getByPlaceholderText('Exact expected output...');
    const sampleInput = screen.getByPlaceholderText('Type sample output to verify PASS/FAIL...');

    fireEvent.change(expInput, { target: { value: '9' } });
    fireEvent.change(sampleInput, { target: { value: '8' } });
    expect(await screen.findByText('FAILED')).toBeInTheDocument();

    fireEvent.change(sampleInput, { target: { value: '9' } });
    expect(await screen.findByText('PASSED')).toBeInTheDocument();
  });

  it('omits empty testcaseAnswers and falls back gracefully when save_participant_answer schema lacks p_testcase_answers', async () => {
    const fakeSession = {
      participant: {
        id: 'part-1',
        full_name: 'Arjun Kumar',
        register_number: '22CSE045'
      },
      session_token: 'tok-123',
      server_now: new Date().toISOString()
    };

    mockRpc.mockResolvedValueOnce({
      data: { saved: true, question_id: 'q1', question_number: 1, updated_at: '2026-01-01T00:00:00Z' },
      error: null
    });

    await saveParticipantAnswer(fakeSession, 1, 'q1', '42', {});
    expect(mockRpc).toHaveBeenCalledWith('save_participant_answer', {
      p_participant_id: 'part-1',
      p_session_token: 'tok-123',
      p_round_number: 1,
      p_question_id: 'q1',
      p_answer_text: '42'
    });

    mockRpc
      .mockResolvedValueOnce({
        data: null,
        error: {
          code: 'PGRST202',
          message:
            'Could not find the function public.save_participant_answer(p_answer_text, p_participant_id, p_question_id, p_round_number, p_session_token, p_testcase_answers) in the schema cache'
        }
      })
      .mockResolvedValueOnce({
        data: { saved: true, question_id: 'q2', question_number: 2, updated_at: '2026-01-01T00:00:01Z' },
        error: null
      });

    const res = await saveParticipantAnswer(fakeSession, 1, 'q2', '', { '1': '99' });
    expect(res.saved).toBe(true);
    expect(mockRpc).toHaveBeenLastCalledWith('save_participant_answer', {
      p_participant_id: 'part-1',
      p_session_token: 'tok-123',
      p_round_number: 1,
      p_question_id: 'q2',
      p_answer_text: 'Case 1: 99'
    });
  });

  it('immediately updates Participant Home from Marks Pending to evaluated marks when results are updated', async () => {
    const fakeSession = {
      participant: {
        id: 'part-1',
        full_name: 'Arjun Kumar',
        register_number: '22CSE045'
      },
      session_token: 'tok-123',
      server_now: new Date().toISOString()
    };

    window.sessionStorage.setItem('mind_decode_participant_session', JSON.stringify(fakeSession));

    let evaluated = false;
    mockRpc.mockImplementation(async (fnName: string) => {
      if (fnName === 'participant_restore_session') return { data: fakeSession, error: null };
      if (fnName === 'get_participant_portal_state') {
        return {
          data: {
            participant: fakeSession.participant,
            server_now: new Date().toISOString(),
            rounds: [
              {
                round_id: 'r1',
                round_number: 1,
                name: 'ROUND 1 – BEGINNER',
                difficulty: 'BEGINNER',
                required_question_count: 5,
                published_question_count: 5,
                duration_minutes: 75,
                is_round_active: true,
                is_round_locked: false,
                is_round_paused: false,
                is_authorized: true,
                is_participant_locked: false,
                progress_status: 'completed',
                ui_status: 'Completed',
                started_at: new Date().toISOString(),
                server_deadline: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
                completed_at: new Date().toISOString(),
                expired_at: null,
                remaining_seconds: 3600,
                viewed_questions: [1],
                current_question_number: 1,
                result: evaluated
                  ? {
                      marks_obtained: 80,
                      max_marks: 100,
                      percentage: 80,
                      remarks: 'Manual evaluation',
                      evaluated_at: new Date().toISOString()
                    }
                  : null
              }
            ]
          },
          error: null
        };
      }
      return { data: {}, error: null };
    });

    renderAppAt('/home');
    expect(await screen.findByText('Marks Pending')).toBeInTheDocument();

    evaluated = true;
    fireEvent(window, new Event('focus'));

    expect(await screen.findByTestId('participant-score-summary')).toHaveTextContent('80 / 100 Marks');
    expect(screen.getByTestId('round-scorecard-1')).toHaveTextContent('80 / 100 Marks');
  });
});
