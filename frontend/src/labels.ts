// Names for the codes the server sends, so no page shows `predict_output` or `review_diff`.
import type { HelpKind } from './api'

/** A kind of question, as a learner would call it. */
export const KIND_LABEL: Record<string, string> = {
  mcq: 'Multiple choice', short: 'Short answer', predict_output: 'Predict the output', parsons: 'Put lines in order',
  numeric: 'Number or expression', code: 'Write code', modify: 'Change code', fix: 'Fix a bug', shell: 'Shell task',
  scenario: 'Scenario', review_diff: 'Code review', design: 'Design writing', explain: 'Explain it', prompt: 'Write a prompt',
  two_tier: 'Which and why', contrast: 'Tell them apart', sql: 'SQL query', debug: 'Find and fix the bug', delegate: 'Spec it for an agent',
  // Codebase questions
  locate: 'Find it in the code', trace: 'Trace the flow', impact: 'What a change breaks',
  planted_bug: 'Find the planted bug', change: 'Change the real code',
  // Theory subjects (a study's claim, a position) and problems ones (a flawed proof, a whole one)
  critique: 'Judge the argument', argue: 'Build an argument',
}

/** The kinds of help on a lesson part, in menu order (their number keys): engine/lesson_help.py. `doing`: while it's written. */
export const HELP_KINDS: { kind: HelpKind; label: string; blurb: string; doing: string }[] = [
  { kind: 'picture', label: 'Picture it', blurb: 'A diagram of how it fits together', doing: 'Drawing it' },
  { kind: 'example', label: 'Another example', blurb: 'Same skill, a different setting', doing: 'Writing another example' },
  { kind: 'deeper', label: 'Go deeper', blurb: 'Why it works, one layer down', doing: 'Going a layer deeper' },
  { kind: 'differently', label: 'Say it differently', blurb: 'Plainer words or an analogy', doing: 'Saying it differently' },
  { kind: 'compare', label: 'Compare it', blurb: "How it differs from what it's confused with", doing: 'Comparing it' },
  { kind: 'breaks', label: 'When it breaks', blurb: 'Edge cases and the common mistake', doing: 'Working out when it breaks' },
  { kind: 'trace', label: 'Step through it', blurb: 'Watch the state change, guessing each step', doing: 'Working through its steps' },
  { kind: 'chart', label: 'Chart it', blurb: 'The numbers behind it, drawn', doing: 'Charting it' },
]


export const helpLabel = (kind: string) => HELP_KINDS.find((k) => k.kind === kind)?.label ?? kind

/** What each model purpose is for, in plain words (Settings' model choices, Progress' spend). */

export const PURPOSES: [string, string][] = [
  ['generate_items', 'Writing practice questions'],
  ['generate_diagnostic', 'Diagnostic questions'],
  ['lesson', 'Lessons'],
  ['tutor', 'Tutor chat and hints'],
  ['grade', 'Grading short answers (L1-L2)'],
  ['grade_deep', 'Grading L3+, design answers, explanations and second marks'],
  ['resources', 'Finding resources (the web search)'],
  ['resources_extract', 'Listing the resources a search found'],
  ['projects', 'Project proposals'],
  ['code_review', 'Code reviews'],
  ['lesson_suggestions', 'Suggesting lessons after a code review'],
  ['curriculum_research', 'Curriculum research'],
  ['subject_builder', 'Drafting a new subject'],
  ['breakdown', "Breaking a question into its ideas ('New to me')"],
  ['catchup_plan', 'Planning catch-ups and new topics'],
  ['note_check', 'Checking your notes for accuracy'],
  ['misconception_match', 'Spotting a wrong idea you keep coming back to'],
  ['clarify', 'Tidying a tutor answer to keep in a lesson'],
  ['code_notes', "Explaining a lesson's code (What this code does)"],
  ['lesson_help', 'Help on a lesson part (Help me get this)'],
  ['lesson_help_trace', 'Step-by-step traces on a lesson part'],

  ['check_key', 'Checking answer keys (answering new questions blind)'],
  ['check_key_confirm', 'Confirming a key the first check disagreed with'],
  ['check_rubric', 'Checking that written questions ask for everything they mark'],
  ['check_rubric_confirm', 'Confirming and rewording a question that marks something it never asked for'],
  ['tutor_help_kind', 'Telling whether you asked the tutor for help or what a question means'],
  ['tag_concepts', 'Working out which key concept a question tests'],
  ['open_book', 'Choosing open-book questions and writing their reference cards'],
  ['run_learner_prompt', 'Running your prompts (prompt problems)'],
  ['delegate_impl', 'The agent that implements your specs'],
  ['interview_own', 'Preparing interview questions you add (Prepare now)'],
  ['interview_breakdown', 'Breaking a design question into small questions (Break it down)'],
  ['codebase_topup', 'Writing codebase questions in the app (Write more)'],
  ['interview_research', "Searching the web for a company's current interviews"],
  ['interview_structure', 'Turning that research into an interview profile'],
  ['interview_write', "Writing interview questions when an application's run out"],
  ['interview_followup', "Choosing the interviewer's next follow-up"],
  ['interviewer', 'The interviewer answering your clarifying questions'],
  ['grade_interview', 'Marking a whole interview exchange'],
  ['interview_pair', 'The AI pair in AI-assisted coding drills'],
  ['grade_ai_round', 'Marking an AI-allowed coding round'],
]

/** Spend by purpose: the model purposes, plus overnight batches (written at half price). */
export const PURPOSE_LABEL: Record<string, string> = {
  ...Object.fromEntries(PURPOSES),
  batch: 'Questions written overnight (half price)',
}

/** `kind`, named: its label, or the code with its underscores as spaces if it's one this list hasn't met. */
export const kindLabel = (kind: string) => KIND_LABEL[kind] ?? kind.replace(/_/g, ' ')
