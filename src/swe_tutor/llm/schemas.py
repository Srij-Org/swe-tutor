"""Shapes of everything Claude returns, enforced with structured outputs.

Fields are all required (structured outputs work best that way); "not applicable" values are
empty strings, empty lists or -1, as documented per field.
"""

from typing import Literal

from pydantic import BaseModel, Field

ItemKind = Literal["mcq", "short", "predict_output", "parsons", "code", "modify", "fix", "shell", "numeric",
                   "scenario", "review_diff", "design", "two_tier", "prompt", "delegate"]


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


class GeneratedItem(BaseModel):
    kind: ItemKind
    difficulty: int = Field(description="1 easy, 2 medium, 3 hard (within the level)")
    prompt: str = Field(description="Markdown question. Put code in fenced ```python blocks.")
    choices: list[str] = Field(description="mcq only: 3-5 options; otherwise []")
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
                                          "otherwise ''")
    tests: str = Field(
        description="code/modify/fix: a pytest file that does `from solution import *`; shell: a bash script that exits "
                    "0 only when the task is done; otherwise ''"
    )
    reference_answer: str = Field(
        description="A model answer. code/modify/fix: the complete correct solution.py; shell: the commands; mcq: why "
                    "the answer is right."
    )
    rubric: list[str] = Field(description="Key points a full-credit answer must contain (short/scenario/design); else []")
    cases: list[PromptCase] = Field(default_factory=list, description="prompt only: 8-12 test cases, 2-3 visible; "
                                    "otherwise []")
    check: str = Field(default="", description="prompt only: how outputs are checked: label, json, contains or regex; "
                       "otherwise ''")
    explanation: str = Field(description="Shown after answering: why the correct answer is correct, common traps")
    concepts: list[QuestionConcept] = Field(
        description="The 2-5 ideas a learner must already understand to answer, most basic first"
    )
    key_concept: str = Field(default="", description="The one key concept from the topic's list that this question "
                             "tests, copied exactly; '' if none fits")


class ItemBatch(BaseModel):
    items: list[GeneratedItem]


# No field for written-out reasoning in these two: the model thinks before answering anyway, and
# asking it to write its reasoning into the output gets the request refused (Anthropic blocks
# what looks like extracting reasoning traces).
class KeyCheck(BaseModel):
    answer: str = Field(description="The letter of the correct option, or 'none' if no option is correct")
    reason: str = Field(default="", description="For a which-and-why question: the letter of the correct reason, else ''")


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
    met: Literal["yes", "partly", "no"]
    note: str = Field(description="One short line: what in the answer meets it, or what's missing or wrong")


class RubricGrade(GradeResult):
    """A grade with every rubric point judged separately; the score is worked out from them."""

    points: list[RubricPoint] = Field(description="One entry per rubric point, in the rubric's order")


class PointJudgement(BaseModel):
    met: Literal["yes", "partly", "no"]
    note: str = Field(description="One short line: what in the answer meets it, or what's missing or wrong")


class AnswerGrade(BaseModel):
    """A grade with only what the app uses: each numbered rubric point judged in order (not copied
    out again), misconceptions and feedback. The app works out the score and the rest from these.
    Writing the rubric out twice more (hits, misses) and a score it ignored took about a third of
    the time spent waiting for a grade (measured on real answers: 7.3s to 4.9s, same agreement)."""

    points: list[PointJudgement] = Field(description="One judgement per numbered rubric point, in the same order")
    misconceptions: list[str] = Field(description="Specific wrong beliefs revealed by the answer; [] if none")
    feedback: str = Field(description="Markdown feedback addressed to the learner (second person)")
    score: float = Field(default=0.0, description="Only when there is no rubric: 0.0 to 1.0")


class NoteCheck(BaseModel):
    ok: bool = Field(description="True when every point in the note is accurate (incomplete is fine)")
    comment: str = Field(description="If not ok: which point is wrong and the correct idea, 1-2 sentences, "
                                     "addressed to the learner as 'you'. '' if ok")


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


class LessonContent(BaseModel):
    title: str
    hook: str = Field(description="1-2 sentences: why this matters when building real products")
    parts: list[LessonPart] = Field(description="2-4 parts, one small skill each, in teaching order")
    key_takeaways: list[str]
    common_mistakes: list[str]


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
