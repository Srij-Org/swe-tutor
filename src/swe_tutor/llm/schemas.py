"""Shapes of everything Claude returns, enforced with structured outputs.

Fields are all required (structured outputs work best that way); "not applicable" values are
empty strings, empty lists or -1, as documented per field.
"""

from typing import Literal

from pydantic import BaseModel, Field, PrivateAttr

ItemKind = Literal["mcq", "short", "predict_output", "parsons", "code", "modify", "fix", "shell", "numeric",
                   "scenario", "review_diff", "design", "two_tier", "prompt", "delegate",
                   # Situations matched to one of 2-3 easily confused ideas (curriculum/contrasts.yaml).
                   "contrast",
                   # One SQLite query on the question's tables, marked on its result (the SQL lab).
                   "sql",
                   # A small package with a failing test: fix it and say the root cause (the debugging lab).
                   "debug",
                   # Codebase questions only (engine/repo_import.py): where something is, a flow in order, what
                   # a change breaks, and a real function with one line changed.
                   "locate", "trace", "impact", "planted_bug",
                   # A change to the real code, its tests run on it (runner/repo_runner.py).
                   "change",
                   # Theory subjects: judge whether a described study's claim follows (critique), and
                   # argue a position from the evidence (argue).
                   "critique", "argue"]


class QuestionConcept(BaseModel):
    name: str = Field(description="A short name for an idea the learner must already understand (2-5 words)")
    what: str = Field(description="One plain-English line saying what it is. Never hints at the answer.")
    phrase: str = Field(description="Plain words copied exactly from the question where it appears (not a formula); else ''")


class Breakdown(BaseModel):
    concepts: list[QuestionConcept]


class PromptCase(BaseModel):
    input: str = Field(description="What the model receives (the user message), e.g. one support ticket")
    expected: str = Field(description="label: the label; json: a JSON object of the fields that must match; "
                                      "contains: required pieces of text separated by ' | '; regex: a full-match regex")
    visible: bool = Field(description="true for the 2-3 shown to the learner as examples; false for the hidden tests")


class ProjectFile(BaseModel):
    path: str = Field(description="A relative path such as shop/cart.py (no leading / and no ..)")
    content: str = Field(description="The whole file")


class ContrastCase(BaseModel):
    text: str = Field(description="A short concrete situation (one or two sentences) that calls for exactly one of "
                                  "the labels, without naming any label or its defining term")
    answer_index: int = Field(description="Index into choices of the label this situation calls for")
    why: str = Field(description="One sentence: what in the situation decides it")


class GeneratedItem(BaseModel):
    kind: ItemKind
    difficulty: int = Field(description="1 easy, 2 medium, 3 hard (within the level)")
    prompt: str = Field(description="Markdown question. Put code in fenced ```python blocks.")
    choices: list[str] = Field(description="mcq: 3-5 options; contrast: the labels given, in order; otherwise []")
    answer_index: int = Field(description="mcq/two_tier: index of the correct choice; otherwise -1")
    reasons: list[str] = Field(default_factory=list, description="two_tier only: 3-4 reasons why, one right and the "
                               "others each a specific misconception learners hold, written as a belief; otherwise []")
    reason_index: int = Field(default=-1, description="two_tier only: index of the right reason; otherwise -1")
    expected_output: str = Field(description="predict_output: exact stdout of the code; numeric: the answer, a number or "
                                             "expression such as 0.25, 3/4 or sqrt(2)/2; otherwise ''")
    tolerance: float = Field(default=0.0, description="numeric only: relative tolerance accepted (0.01 for "
                                                      "calculations, 0.5 for back-of-the-envelope estimates); otherwise 0")
    parsons_lines: list[str] = Field(
        description="parsons only: the solution's lines in the correct order, with indentation; otherwise []"
    )
    starter_code: str = Field(description="code: function signature and docstring to start from; modify: the complete "
                                          "working program to change; fix: the complete program containing the bug; "
                                          "shell: a bash script creating the starting files ('' for an empty folder); "
                                          "sql: the SQL that creates and fills the tables; "
                                          "otherwise ''")
    tests: str = Field(
        description="code/modify/fix: a pytest file that does `from solution import *`; shell: a bash script that exits "
                    "0 only when the task is done; otherwise ''"
    )
    reference_answer: str = Field(
        description="A model answer. code/modify/fix: the complete correct solution.py; shell: the commands; mcq: why "
                    "the answer is right; sql: the query."
    )
    rubric: list[str] = Field(description="Key points a full-credit answer must contain (short/scenario/design); else []")
    cases: list[PromptCase] = Field(default_factory=list, description="prompt only: 8-12 test cases, 2-3 visible; "
                                    "otherwise []")
    check: str = Field(default="", description="prompt only: how outputs are checked: label, json, contains or regex; "
                       "otherwise ''")
    files: list[ProjectFile] = Field(default_factory=list, description="debug only: the package, 2-4 Python files "
                                     "with one realistic bug; otherwise []")
    reference_files: list[ProjectFile] = Field(default_factory=list, description="debug only: the fixed version of "
                                               "each file the fix changes (the same paths); otherwise []")
    contrast_cases: list[ContrastCase] = Field(default_factory=list, description="contrast only: 3-5 situations, "
                                               "every label used at least once; otherwise []")
    explanation: str = Field(description="Shown after answering: why the correct answer is correct, common traps")
    concepts: list[QuestionConcept] = Field(
        description="The 2-5 ideas a learner must already understand to answer, most basic first"
    )
    key_concept: str = Field(default="", description="The one key concept from the topic's list that this question "
                             "tests, copied exactly; '' if none fits")
    # Set by the app, never by the writer: its rubric was checked against its prompt (llm/quality.py).
    _rubric_checked: bool = PrivateAttr(default=False)
    # What each of its points marks, shown under a case question before you answer (llm/quality.py).
    _marked_on: list[str] = PrivateAttr(default_factory=list)


class ItemBatch(BaseModel):
    items: list[GeneratedItem]


class OpenBookVerdict(BaseModel):
    index: int = Field(description="The question's number, as given")
    open_book: bool = Field(description="true when answering from memory has no lasting value and the question "
                                        "still tests reasoning with the reference beside it")
    why: str = Field(description="One sentence: what memory would hold here, and why that is or isn't worth it")
    reference: str = Field(description="open_book only: a Markdown reference card of the facts an engineer would "
                                       "look up (under 150 words), never the answer; otherwise ''")


class OpenBookVerdicts(BaseModel):
    verdicts: list[OpenBookVerdict]


# No field for written-out reasoning in these two: the model thinks before answering anyway, and
# asking it to write its reasoning into the output gets the request refused (Anthropic blocks
# what looks like extracting reasoning traces).
class KeyCheck(BaseModel):
    answer: str = Field(description="The letter of the correct option, or 'none' if no option is correct")
    reason: str = Field(default="", description="For a which-and-why question: the letter of the correct reason, else ''")


class RubricCheck(BaseModel):
    unasked: list[int] = Field(description="The numbers of the points that aren't fair; [] when they all are")
    why: str = Field(default="", description="One line: what's wrong with them; '' when they're fair")
    marked_on: list[str] = Field(default_factory=list, description="One short phrase per point, in order: the part of "
                                 "the question it marks, never the answer")


class RubricRepair(BaseModel):
    unasked: list[int] = Field(description="The numbers of the points that aren't fair; [] when they all are")
    why: str = Field(default="", description="One line: what's wrong with them; '' when they're fair")
    prompt: str = Field(default="", description="The whole question, reworded to be fair; '' when it already is")
    rubric: list[str] = Field(default_factory=list, description="Its points after the repair; [] when it's already fair")
    marked_on: list[str] = Field(default_factory=list, description="One short phrase per point left, in order: the part "
                                 "of the question it marks, never the answer. Always given")


class HelpAsked(BaseModel):
    help: list[int] = Field(description="The numbers of the messages that ask for help with the answer; [] when they "
                                        "only ask what something means")


class ConceptTag(BaseModel):
    index: int = Field(description="The question's number, as given")
    key_concept: str = Field(description="The one listed concept it tests, copied exactly; '' if none of them")


class ConceptTags(BaseModel):
    tags: list[ConceptTag]


class NumericSolution(BaseModel):
    answer: str = Field(description="The final answer only: a number or expression such as 120, 3/4 or sqrt(2)/2")


class GradeResult(BaseModel):
    score: float = Field(description="0.0 to 1.0")
    verdict: Literal["correct", "partially_correct", "incorrect"]
    feedback: str = Field(description="Markdown feedback addressed to the learner (second person)")
    rubric_hits: list[str]
    missing: list[str] = Field(description="Key points the answer missed")
    misconceptions: list[str] = Field(description="Specific wrong beliefs revealed by the answer; [] if none")


class RubricPoint(BaseModel):
    point: str = Field(description="The rubric point, copied as given")
    met: Literal["yes", "mostly", "partly", "no"]
    note: str = Field(description="One short line: what in the answer meets it, or what's missing or wrong")
    # Set by the app (grade.grade_with_claude): False for a point the question never asked for, which isn't marked.
    asked: bool = Field(default=True, description="Leave as true")


class RubricGrade(GradeResult):
    """A grade with every rubric point judged separately; the score is worked out from them."""

    points: list[RubricPoint] = Field(description="One entry per rubric point, in the rubric's order")


class PointJudgement(BaseModel):
    met: Literal["yes", "mostly", "partly", "no"]
    note: str = Field(description="One short line: what in the answer meets it, or what's missing or wrong")


class AiRoundGrade(BaseModel):
    """An AI-allowed coding round (llm/interview.py grade_ai_round), judged on how the AI was used."""

    decomposition: PointJudgement = Field(description="Split the task into steps rather than pasting it whole")
    steering: PointJudgement = Field(description="Clear specs to the assistant; caught and corrected its mistakes")
    verification: PointJudgement = Field(description="Checked the work: ran tests, edge cases, read the code")
    explanation: PointJudgement = Field(description="Explained what changed, why, and the risks, in their own words")
    feedback: str = Field(description="Markdown feedback addressed to the learner (second person)")


class AnswerGrade(BaseModel):
    """A grade with only what the app uses: each numbered rubric point judged in order (not copied
    out again), misconceptions and feedback. The app works out the score and the rest from these.
    Writing the rubric out twice more (hits, misses) and a score it ignored took about a third of
    the time spent waiting for a grade (measured on real answers: 7.3s to 4.9s, same agreement)."""

    points: list[PointJudgement] = Field(description="One judgement per numbered rubric point, in the same order")
    misconceptions: list[str] = Field(description="Specific wrong beliefs revealed by the answer; [] if none")
    feedback: str = Field(description="Markdown feedback addressed to the learner (second person)")
    score: float = Field(default=0.0, description="Only when there is no rubric: 0.0 to 1.0")


class AskedPoint(BaseModel):
    """A point of a study question's answer: what the question asks of it is settled before it's judged
    (told only to ignore unasked demands, the marker still marked them down: 2026-12-19)."""

    asked_for: str = Field(description="First: the part of this point the question asks for, in a few words; 'none' if no part")
    met: Literal["yes", "mostly", "partly", "no"] = Field(description="Judged on asked_for alone")
    note: str = Field(description="One short line: what in the answer meets asked_for, or what of it is missing or wrong")


class StudyGrade(AnswerGrade):
    points: list[AskedPoint] = Field(description="One judgement per numbered rubric point, in the same order")


class MisconceptionMatch(BaseModel):
    index: int = Field(description="The new idea's index in the request")
    existing_id: int | None = Field(description="The id of the listed idea it repeats, or null")
    same_as_new: int | None = Field(description="The index of an earlier new idea it repeats, or null")


class MisconceptionMatches(BaseModel):
    matches: list[MisconceptionMatch]


class NoteCheck(BaseModel):
    ok: bool = Field(description="True when every point in the note is accurate (incomplete is fine)")
    comment: str = Field(description="If not ok: which point is wrong and the correct idea, 1-2 sentences, "
                                     "addressed to the learner as 'you'. '' if ok")


class ClarificationDraft(BaseModel):
    question: str = Field(description="The learner's question, clearly worded in their voice, one sentence")
    answer_md: str = Field(description="A self-contained answer in markdown, at most about 120 words")


class WorkedStep(BaseModel):
    subgoal: str = Field(default="", description="A short label (2-5 words) for the purpose of this step, "
                         "e.g. 'Set up the accumulator'; reuse the same label for the same purpose across examples")
    step: str = Field(description="What is done in this step (markdown, may include code)")
    why_prompt: str = Field(description="A self-explanation question: why is this step done this way?")
    why_answer: str = Field(description="The answer to why_prompt")


class WorkedExample(BaseModel):
    problem: str
    steps: list[WorkedStep]
    final_answer: str


class LessonPart(BaseModel):
    skill: str = Field(description="The one small skill this part teaches, 2-6 words")
    explanation_md: str = Field(description="Markdown, at most about 150 words: just enough to follow the worked example")
    worked_example: WorkedExample
    questions: list[GeneratedItem] = Field(
        description="2 quick questions on exactly this skill, like the worked example; the second is asked only "
        "if the first is missed"
    )


class PartRewrite(BaseModel):
    """One lesson part written again ("Help me get this", after several requests): same skill, same
    questions, a new explanation and worked example."""

    explanation_md: str = Field(description="Markdown, at most about 150 words: just enough to follow the worked example")
    worked_example: WorkedExample


class Finding(BaseModel):
    """A research finding a theory lesson rests on, with how well it holds up (shown as a label)."""

    claim: str = Field(description="What was found, in one plain sentence")
    source: str = Field(description="Who showed it and when, as a textbook cites it: 'Loftus & Palmer (1974)'; "
                                    "a review or meta-analysis where there is one")
    strength: Literal["established", "mixed", "contested", "failed_to_replicate"] = Field(
        description="established: replicated, broad agreement; mixed: some support and some failures; contested: "
                    "experts actively disagree; failed_to_replicate: a well-known finding that didn't hold up")


class LessonContent(BaseModel):

    title: str
    hook: str = Field(description="1-2 sentences: why this matters when building real products")
    parts: list[LessonPart] = Field(description="2-4 parts, one small skill each, in teaching order")
    key_takeaways: list[str]
    common_mistakes: list[str]
    findings: list[Finding] = Field(default_factory=list, description="Theory subjects only: the 1-4 research "
                                    "findings the lesson rests on, each with how well it holds up; [] otherwise")


class TraceStep(BaseModel):
    label: str = Field(description="What happens at this step, a few words: 'i = 2', 'Server receives SYN'")
    state: dict[str, str] = Field(description="Every tracked column's value after this step, column -> value")
    note: str = Field(description="1-2 sentences: what changed and why")
    predict: str = Field(default="", description="Optional question asked before this step is shown: "
                         "'What will log.txt hold now?'; '' when there's nothing worth predicting")


class Trace(BaseModel):
    title: str
    columns: list[str] = Field(description="The things being tracked (variables, structures, messages), in display order")
    steps: list[TraceStep] = Field(description="4-10 steps; the first is the starting state")


class ChartSeries(BaseModel):
    name: str
    points: list[tuple[float, float]] = Field(description="(x, y) points, x ascending")


class Chart(BaseModel):
    kind: Literal["line", "bar"]
    x_label: str
    y_label: str
    log_y: bool = False
    series: list[ChartSeries] = Field(description="1-3 series")
    notice: str = Field(description="One sentence: what to notice in the chart")


class HelpCard(BaseModel):
    fits: bool = Field(description="False when this kind of help doesn't suit the part (e.g. a chart with no numbers)")
    better_kind: str = Field(default="", description="When fits is false: the kind that would help instead; else ''")
    title: str = Field(description="A short title, 2-6 words")
    body_md: str = Field(description="The help, markdown, at most about 200 words")
    trace: Trace | None = Field(default=None, description="trace only: the step-by-step states; otherwise null")
    chart: Chart | None = Field(default=None, description="chart only: the chart; otherwise null")
    check: GeneratedItem | None = Field(default=None, description="One quick question on exactly what this card "
                                        "explained, of an allowed kind; null when fits is false")


class CodeNotes(BaseModel):

    notes: list[str] = Field(description="One explanation per code block, in the order the blocks were given")


class FoundResource(BaseModel):
    url: str
    title: str
    kind: Literal["article", "video", "book", "docs", "course", "lab", "leetcode"]
    why: str = Field(description="One or two sentences: why this resource, for this learner, now")
    est_minutes: int
    level: Literal["beginner", "intermediate", "advanced"]
    free: bool
    author: str = Field(description="Author, channel or publisher; '' if unknown")


class ResourceList(BaseModel):
    resources: list[FoundResource]


class MilestoneSpec(BaseModel):
    title: str
    description: str
    acceptance: list[str] = Field(description="Concrete, checkable acceptance criteria")
    topic_ids: list[str]


class ProjectSpec(BaseModel):
    title: str
    pitch: str
    why_this_helps: str
    topic_ids: list[str]
    est_hours: int
    stack: list[str]
    milestones: list[MilestoneSpec]
    scale_challenges: list[str] = Field(description="'Now make it handle X' extensions that force tradeoff thinking")


class ProjectProposals(BaseModel):
    projects: list[ProjectSpec]


class ReviewIssue(BaseModel):
    severity: Literal["blocker", "important", "nit"]
    location: str = Field(description="file:line or area of the code")
    explanation: str
    hint: str = Field(description="A nudge toward the fix, not the fix itself")


class TopicEvidence(BaseModel):
    topic_id: str
    level: int
    score: float


class CodeReview(BaseModel):
    summary: str
    strengths: list[str]
    issues: list[ReviewIssue]
    design_questions: list[str] = Field(description="Questions about the tradeoffs behind the design choices")
    acceptance_met: list[bool] = Field(description="One entry per acceptance criterion, in order ([] if none given)")
    passed: bool
    topic_evidence: list[TopicEvidence]
    writing: list[str] = Field(
        default_factory=list,
        description="1-3 notes on the writing: commit messages, README, docstrings, comments and the build log")


class SuggestedLesson(BaseModel):
    """A lesson worth building after a code review: on an existing topic, or a new one."""

    points: list[int] = Field(description="Numbers of the review points it comes from (at least one)")
    already_suggested: int | None = Field(description="Id of a listed suggestion for the same gap; null if none")
    title: str = Field(description="The skill, 2-8 plain words")
    why: str = Field(description="1-2 sentences to the learner; never quotes their code, files or names")
    covers: list[str] = Field(description="2-4 short lines: what the lesson would teach")
    topic_id: str = Field(description="The existing topic that teaches it; '' if none does")
    level: int = Field(description="The depth level, 1-5, that would fix the gap; 1 for a new topic")
    new_track_id: str = Field(description="For a new topic: the track it belongs in; otherwise ''")
    new_name: str = Field(description="For a new topic: its name; otherwise ''")
    new_summary: str = Field(description="For a new topic: one sentence on what it covers; otherwise ''")
    new_key_terms: list[str] = Field(description="For a new topic: 2-5 key terms; otherwise []")
    new_prereq_ids: list[str] = Field(description="For a new topic: existing topics it builds on; otherwise []")


class SuggestedLessons(BaseModel):
    lessons: list[SuggestedLesson] = Field(description="0-3 suggestions, most useful first")


class FollowOn(SuggestedLesson):
    """A lesson that takes one the learner built further."""

    after: list[int] = Field(description="Numbers (from 1) of the lessons earlier in this list it builds on; [] if none")


class FollowOns(BaseModel):
    lessons: list[FollowOn] = Field(description="0-4 lessons, in the order to learn them")


class RequiredBy(BaseModel):
    id: str = Field(description="An existing topic (or another proposal) that builds on the new one")
    level: int = Field(description="The depth of the new topic it needs: 1 or 2")


class TopicProposal(BaseModel):
    track_id: str
    id: str
    name: str
    summary: str
    prereq_ids: list[str] = Field(description="Topics it builds on: existing ids, or ids of other proposals here")
    required_by: list[RequiredBy] = Field(
        default_factory=list, description="Existing topics that genuinely build on this one ([] if none)")
    key_terms: list[str] = Field(default_factory=list, description="3-6 key terms it teaches")
    levels: list[str] = Field(
        default_factory=list, description="Five entries, L1 Recall to L5 Design: what each depth means for this topic")
    target_level: int = Field(default=3, description="2-4: the depth a well-rounded engineer needs")
    core_concepts: list[str] = Field(default_factory=list, description="Ids of 1-3 existing core concepts it belongs to")
    rationale: str


class CurriculumProposal(BaseModel):
    summary: str
    new_topics: list[TopicProposal]


class CatchupTopic(BaseModel):
    """How one unfamiliar concept is taught: an existing topic, or a new one for the curriculum."""

    concept: str = Field(description="The concept's name, as given")
    existing_topic_id: str = Field(description="Id of the curriculum topic that teaches it; '' if none does")
    level: int = Field(description="Depth level needed to answer the question: 1 or 2")
    new_track_id: str = Field(description="For a new topic: the track it belongs in; otherwise ''")
    new_id: str = Field(description="For a new topic: a short kebab-case id with the track's prefix; otherwise ''")
    new_name: str = Field(description="For a new topic: its name, unique and not an existing topic or concept name; else ''")
    new_summary: str = Field(description="For a new topic: one sentence on what it covers; otherwise ''")
    new_key_terms: list[str] = Field(description="For a new topic: 2-5 key terms; otherwise []")
    new_prereq_ids: list[str] = Field(description="For a new topic: ids of existing topics it builds on; otherwise []")


class CatchupPlanResult(BaseModel):
    topics: list[CatchupTopic] = Field(description="One entry per concept, most fundamental first")


# ---------------------------------------------------------------- interview prep


class InterviewPoint(BaseModel):
    point: str = Field(description="One thing a strong answer shows, marked on its own")
    dimension: str = Field(description="correctness, complexity, approach, code_quality, edge_cases, technique, "
                           "communication, accuracy, depth, tradeoffs, requirements, estimates, api, data_model, "
                           "architecture, scaling, reliability or ai_use")
    topic_id: str = Field(description="The curriculum topic id it's evidence for ('' for the question's own; "
                          "technique points: '')")
    tier: int = Field(description="1 core (any pass needs it), 2 solid, 3 the role's real bar")


class InterviewFollowUp(BaseModel):
    question: str = Field(description="What the interviewer asks next")
    answer: str = Field(description="A model answer to it")
    points: list[InterviewPoint] = Field(description="1-2 points the answer to it is marked on")


class InterviewQuestion(GeneratedItem):
    """An interview question: a bank question plus what interview drills need."""

    points: list[InterviewPoint] = Field(description="The main answer's points, 2-5 (code: not the hidden tests)")
    follow_ups: list[InterviewFollowUp] = Field(description="Explain-style and design questions: 2-3 probing "
                                                "follow-ups; quick ones (mcq, two_tier): []")
    example_tests: str = Field(default="", description="code: a short pytest file of 1-2 visible examples (the hidden "
                               "`tests` cover the rest); otherwise ''")
    minutes: int = Field(description="A realistic time for this question in the interview")
    givens: str = Field(default="", description="A one-section system design question only: what's already settled "
                        "in the earlier sections, short (the requirements, numbers or API to take as given); "
                        "otherwise ''")


class InterviewBatch(BaseModel):
    items: list[InterviewQuestion]


class OwnQuestion(BaseModel):
    """A question the learner pasted in, prepared for drills (engine/own_questions.py)."""

    behavioural: bool = Field(description="True only for a behavioural question (the learner's conduct, teamwork, "
                              "conflict, motivation): then items is []")
    tidied: str = Field(description="The question in the learner's own words with spelling, grammar and punctuation "
                        "fixed and nothing else changed: the same ask, the same constraints, nothing added or removed")
    topic_id: str = Field(description="The curriculum topic id the question is most about, copied exactly from the "
                          "outline")
    ml: bool = Field(description="design: an ML/AI system design question; otherwise false")
    items: list[InterviewQuestion] = Field(description="knowledge or coding: exactly one item; design: exactly five, "
                                           "one per stage in order; behavioural: []")


class TopupQuestions(BaseModel):
    questions_yaml: str = Field(description="The questions as YAML: a list under the key questions")


class FollowUpChoice(BaseModel):
    choice: int = Field(description="The number of the follow-up to ask, or -1 for none")


class ProfileRound(BaseModel):
    type: Literal["coding", "design", "knowledge"]
    count: int = Field(description="How many rounds of this type in the process")
    minutes: int = Field(description="Typical length of one round")
    can_run_code: bool = Field(description="coding: whether candidates can run their code (e.g. CoderPad); else false")
    ai_allowed: bool = Field(description="Whether an AI assistant is allowed in this round")
    editor: str = Field(description="The tool used, if known ('' if not)")
    ml: bool = Field(description="design: ML/AI system design; else false")
    notes: str = Field(description="What this round is like, in a sentence or two")


class ProfileFocus(BaseModel):
    topic_id: str = Field(description="A curriculum topic id, copied exactly from the outline")
    round: Literal["coding", "design", "knowledge"]
    why: str = Field(description="Why these interviews lean on it, in a short line")


class ProfileReported(BaseModel):
    round: Literal["coding", "design", "knowledge"]
    title: str = Field(description="The question or LeetCode problem's title only, never its statement")
    leetcode_slug: str = Field(description="The LeetCode slug if it is one ('' if not)")
    source_title: str
    source_url: str = Field(description="The URL where this was reported, exactly as found")
    reported_on: str = Field(description="When it was reported, YYYY-MM or YYYY-MM-DD ('' if unknown)")


class InterviewProfileDraft(BaseModel):
    summary: str = Field(description="The process in 1-3 sentences")
    level: str = Field(description="intern, graduate, junior or mid")
    rounds: list[ProfileRound]
    focus: list[ProfileFocus] = Field(description="5-12 curriculum topics these interviews lean on")
    bar_coding: str = Field(description="What a strong coding answer shows here ('' if no coding round)")
    bar_design: str = Field(description="What a strong design answer shows here ('' if none)")
    bar_knowledge: str = Field(description="What a strong role-knowledge answer shows here ('' if none)")
    reported: list[ProfileReported] = Field(description="Questions people report being asked, with sources")
    sources: list[str] = Field(description="URLs of the sources used")
    proposals: list[TopicProposal] = Field(description="Skills these interviews ask that no curriculum topic teaches "
                                           "([] if none)")


# ---------------------------------------------------------------- a new subject (llm/subject_builder.py)


class DraftPrereq(BaseModel):
    id: str = Field(description="A topic id from this subject")
    level: int = Field(description="Depth that topic must reach first: 1 (knows the terms) or 2 (can explain it)")


class DraftTopic(BaseModel):
    id: str = Field(description="Lowercase, starting with the subject's prefix and a hyphen, e.g. 'ast-orbits'")
    name: str = Field(description="Short title, 1-5 words, unique in the subject")
    summary: str = Field(description="One sentence: what the topic covers")
    prereqs: list[DraftPrereq] = Field(description="Topics needed first (only earlier ones; [] for a starting topic)")
    key_terms: list[str] = Field(description="3-6 key terms or ideas the topic's questions test")
    target_level: int = Field(description="Depth at which it counts as done: 2 (explain), 3 (apply) or 4 (analyse)")


class DraftTrack(BaseModel):
    id: str = Field(description="Lowercase, starting with the subject's prefix and a hyphen")
    name: str
    description: str = Field(description="One or two sentences")
    practice: Literal["", "numbers", "proofs"] = Field(
        description="'numbers' when the track's topics involve calculating, 'proofs' when they're mostly learned by "
                    "building arguments (pure maths), else ''")
    topics: list[DraftTopic]


class DraftConcept(BaseModel):
    id: str = Field(description="Lowercase, starting with the subject's prefix and 'c-', e.g. 'astc-gravity'")
    name: str = Field(description="A big idea that cuts across topics; never the same as a topic's name")
    definition: str = Field(description="One or two plain sentences")
    topics: list[str] = Field(description="Topic ids that use it")


class DraftPair(BaseModel):
    id: str
    anchor: str = Field(description="The topic id the pair is practised from; each topic anchors at most one pair")
    topics: list[str] = Field(description="1-2 topic ids the ideas come from (including the anchor)")
    labels: list[str] = Field(description="2-3 easily confused ideas, each a short noun phrase")
    confused: str = Field(description="One sentence: why people mix them up")


class DraftMisconception(BaseModel):
    id: str
    topics: list[str] = Field(description="Topic ids it belongs to")
    belief: str = Field(description="The wrong idea, as someone holding it would say it")
    why: str = Field(description="Why it's wrong: the evidence or reasoning against it")
    correct: str = Field(description="What's true instead")


class SubjectDraft(BaseModel):
    name: str = Field(description="The subject's name, e.g. 'Astronomy'")
    description: str = Field(description="One sentence for the learner")
    style: Literal["theory", "problems", "hands-on"] = Field(
        description="'theory' when understanding is shown by explaining and applying ideas; 'problems' when it's "
                    "shown by working problems and proofs on paper (maths, physics, much of chemistry, "
                    "economics with models); 'hands-on' only for writing code that runs")
    field: str = Field(description="The adjective in 'a personal <field> tutor', lowercase, e.g. 'astronomy'")
    goal: str = Field(description="The learner's goal in one first-person sentence")
    prefix: str = Field(description="2-4 lowercase letters that start every id in the subject, e.g. 'ast'")
    starts: list[str] = Field(description="1-3 track ids a beginner could start with")
    tracks: list[DraftTrack]
    concepts: list[DraftConcept]
    contrasts: list[DraftPair]
    misconceptions: list[DraftMisconception]
