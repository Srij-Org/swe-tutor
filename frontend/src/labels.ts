// Names for the codes the server sends, so no page shows `predict_output` or `review_diff`.

/** A kind of question, as a learner would call it. */
export const KIND_LABEL: Record<string, string> = {
  mcq: 'Multiple choice', short: 'Short answer', predict_output: 'Predict the output', parsons: 'Put lines in order',
  numeric: 'Number or expression', code: 'Write code', modify: 'Change code', fix: 'Fix a bug', shell: 'Shell task',
  scenario: 'Scenario', review_diff: 'Code review', design: 'Design writing', explain: 'Explain it', prompt: 'Write a prompt',
}

/** `kind`, named: its label, or the code with its underscores as spaces if it's one this list hasn't met. */
export const kindLabel = (kind: string) => KIND_LABEL[kind] ?? kind.replace(/_/g, ' ')
