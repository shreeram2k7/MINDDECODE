-- ============================================================================
-- MIND DECODE — Migration 010: Update Required Question Counts
-- Round 1: 5 questions (20 marks/Q = 100 marks)
-- Round 2: 3 questions (33.33 marks/Q = 100 marks)
-- Round 3: 3 questions (33.33 marks/Q = 100 marks)
-- ============================================================================

UPDATE public.rounds
SET required_question_count = CASE round_number
  WHEN 1 THEN 5
  WHEN 2 THEN 3
  WHEN 3 THEN 3
  ELSE required_question_count
END,
updated_at = now()
WHERE round_number IN (1, 2, 3);

NOTIFY pgrst, 'reload schema';
