// Maths symbols you can insert into answers: what they look like, their LaTeX, and the words you
// might search for them by. `{}` in a snippet is a box to type into (the cursor lands in the first).

export type MathSymbol = { id: string; glyph: string; latex: string; name: string; keys: string }

const S = (id: string, glyph: string, latex: string, name: string, keys = ''): MathSymbol => ({ id, glyph, latex, name, keys })

export const SYMBOLS: MathSymbol[] = [
  // Sums, products and arithmetic
  S('sum', 'Σ', '\\sum_{i=1}^{n} ', 'Sum', 'sum of summation sigma total add up series'),
  S('prod', '∏', '\\prod_{i=1}^{n} ', 'Product', 'product of multiply pi'),
  S('frac', 'a⁄b', '\\frac{}{}', 'Fraction', 'fraction divide divided over ratio quotient'),
  S('sqrt', '√', '\\sqrt{}', 'Square root', 'square root sqrt radical'),
  S('nroot', 'ⁿ√', '\\sqrt[n]{}', 'nth root', 'cube root nth root radical'),
  S('pow', 'xⁿ', '^{}', 'Power', 'power exponent superscript squared cubed to the'),
  S('sub', 'xᵢ', '_{}', 'Subscript', 'subscript index lower'),
  S('times', '×', '\\times ', 'Times', 'multiply times cross product'),
  S('cdot', '·', '\\cdot ', 'Dot (multiply)', 'dot multiply cdot product'),
  S('div', '÷', '\\div ', 'Divide', 'divide division'),
  S('pm', '±', '\\pm ', 'Plus or minus', 'plus minus plusminus'),
  S('abs', '|x|', '\\lvert {} \\rvert', 'Absolute value', 'absolute value modulus magnitude bars'),
  S('floor', '⌊x⌋', '\\lfloor {} \\rfloor', 'Floor', 'floor round down'),
  S('ceil', '⌈x⌉', '\\lceil {} \\rceil', 'Ceiling', 'ceiling ceil round up'),
  S('fact', 'n!', '!', 'Factorial', 'factorial'),
  S('binom', '(ⁿₖ)', '\\binom{n}{k}', 'Binomial (n choose k)', 'binomial choose combinations n choose k'),
  S('mod', 'mod', '\\bmod ', 'Modulo', 'mod modulo remainder'),
  // Relations
  S('neq', '≠', '\\neq ', 'Not equal', 'not equal unequal different'),
  S('approx', '≈', '\\approx ', 'Approximately equal', 'approximately about roughly approx'),
  S('equiv', '≡', '\\equiv ', 'Equivalent / identical', 'equivalent identical congruent'),
  S('leq', '≤', '\\leq ', 'Less than or equal', 'less than or equal at most leq'),
  S('geq', '≥', '\\geq ', 'Greater than or equal', 'greater than or equal at least geq'),
  S('ll', '≪', '\\ll ', 'Much less than', 'much less than'),
  S('gg', '≫', '\\gg ', 'Much greater than', 'much greater than'),
  S('propto', '∝', '\\propto ', 'Proportional to', 'proportional to scales with'),
  S('sim', '∼', '\\sim ', 'Distributed as / similar', 'distributed as follows similar tilde'),
  S('defeq', '≔', '\\coloneqq ', 'Defined as', 'defined as definition is defined'),
  // Calculus
  S('ddx', 'd/dx', '\\frac{d}{dx}', 'Derivative', 'derivative differentiate d dx rate of change'),
  S('partial', '∂', '\\partial ', 'Partial', 'partial curly d'),
  S('pdx', '∂/∂x', '\\frac{\\partial {}}{\\partial x}', 'Partial derivative', 'partial derivative'),
  S('nabla', '∇', '\\nabla ', 'Gradient (nabla)', 'gradient nabla del grad'),
  S('int', '∫', '\\int_{a}^{b} ', 'Integral', 'integral integrate area'),
  S('lim', 'lim', '\\lim_{x \\to {}} ', 'Limit', 'limit lim tends to approaches'),
  S('infty', '∞', '\\infty', 'Infinity', 'infinity infinite'),
  S('to', '→', '\\to ', 'Tends to / maps to', 'arrow to tends maps rightarrow approaches'),
  S('Delta', 'Δ', '\\Delta ', 'Delta (change)', 'delta change difference capital'),
  // Linear algebra
  S('vec', '𝐯', '\\mathbf{}', 'Vector (bold)', 'vector bold matrix'),
  S('arrowvec', 'v⃗', '\\vec{}', 'Vector (arrow)', 'vector arrow'),
  S('hat', 'x̂', '\\hat{}', 'Hat (estimate)', 'hat estimate estimator predicted unit vector'),
  S('T', 'xᵀ', '^\\top', 'Transpose', 'transpose t top'),
  S('inv', 'A⁻¹', '^{-1}', 'Inverse', 'inverse minus one reciprocal'),
  S('norm', '‖x‖', '\\lVert {} \\rVert', 'Norm', 'norm length magnitude euclidean l2'),
  S('norm2', '‖x‖²', '\\lVert {} \\rVert^2', 'Squared norm', 'squared norm sum of squares error'),
  S('dot', 'x·y', 'x \\cdot y', 'Dot product', 'dot product inner scalar product'),
  S('inner', '⟨x,y⟩', '\\langle {}, {} \\rangle', 'Inner product', 'inner product angle brackets'),
  S('matrix', '[⋯]', '\\begin{bmatrix} a & b \\\\ c & d \\end{bmatrix}', 'Matrix (2×2)', 'matrix grid brackets 2x2'),
  S('det', 'det', '\\det ', 'Determinant', 'determinant det'),
  S('tr', 'tr', '\\operatorname{tr}', 'Trace', 'trace'),
  S('rank', 'rank', '\\operatorname{rank}', 'Rank', 'rank'),
  S('R', 'ℝ', '\\mathbb{R}', 'Real numbers', 'real numbers reals r'),
  S('Rn', 'ℝⁿ', '\\mathbb{R}^{n}', 'n-dimensional space', 'real space rn dimensions vector space'),
  S('perp', '⊥', '\\perp ', 'Perpendicular / orthogonal', 'perpendicular orthogonal perp independent'),
  S('otimes', '⊗', '\\otimes ', 'Outer / tensor product', 'outer product tensor kronecker'),
  S('circ', '∘', '\\circ ', 'Composition / elementwise', 'composition compose hadamard elementwise circle'),
  // Probability and statistics
  S('P', 'P(A)', 'P({})', 'Probability', 'probability chance p of'),
  S('given', 'P(A|B)', 'P({} \\mid {})', 'Conditional probability', 'conditional given probability bar'),
  S('E', '𝔼[X]', '\\mathbb{E}[{}]', 'Expected value', 'expected value expectation mean average e'),
  S('Var', 'Var', '\\operatorname{Var}({})', 'Variance', 'variance spread var'),
  S('Cov', 'Cov', '\\operatorname{Cov}({}, {})', 'Covariance', 'covariance cov'),
  S('normal', '𝒩', '\\mathcal{N}(\\mu, \\sigma^2)', 'Normal distribution', 'normal gaussian distribution bell curve n'),
  S('bar', 'x̄', '\\bar{}', 'Bar (sample mean)', 'bar mean average sample overline'),
  S('KL', 'D_KL', 'D_{\\mathrm{KL}}(P \\parallel Q)', 'KL divergence', 'kl divergence kullback leibler relative entropy'),
  S('H', 'H(X)', 'H({})', 'Entropy', 'entropy information h'),
  S('log', 'log', '\\log ', 'Log', 'log logarithm'),
  S('log2', 'log₂', '\\log_2 ', 'Log base 2', 'log base 2 binary logarithm bits'),
  S('ln', 'ln', '\\ln ', 'Natural log', 'natural log ln logarithm'),
  S('exp', 'eˣ', 'e^{}', 'Exponential', 'exponential e to the power exp'),
  // Greek letters
  S('alpha', 'α', '\\alpha ', 'alpha', 'alpha significance level'),
  S('beta', 'β', '\\beta ', 'beta', 'beta coefficient'),
  S('gamma', 'γ', '\\gamma ', 'gamma', 'gamma discount'),
  S('delta', 'δ', '\\delta ', 'delta', 'delta small change'),
  S('epsilon', 'ε', '\\varepsilon ', 'epsilon', 'epsilon error noise small'),
  S('eta', 'η', '\\eta ', 'eta (learning rate)', 'eta learning rate step size'),
  S('theta', 'θ', '\\theta ', 'theta', 'theta angle parameters weights'),
  S('lambda', 'λ', '\\lambda ', 'lambda', 'lambda eigenvalue regularisation regularization rate'),
  S('mu', 'μ', '\\mu ', 'mu (mean)', 'mu mean average'),
  S('pi', 'π', '\\pi ', 'pi', 'pi circle 3.14'),
  S('rho', 'ρ', '\\rho ', 'rho (correlation)', 'rho correlation density'),
  S('sigma', 'σ', '\\sigma ', 'sigma (std dev, sigmoid)', 'sigma standard deviation std sigmoid'),
  S('tau', 'τ', '\\tau ', 'tau', 'tau time constant temperature'),
  S('phi', 'φ', '\\phi ', 'phi', 'phi features angle'),
  S('omega', 'ω', '\\omega ', 'omega', 'omega frequency weight'),
  S('Sigma', 'Σ', '\\Sigma ', 'Sigma (capital, covariance)', 'sigma capital covariance matrix'),
  S('Theta', 'Θ', '\\Theta', 'Theta (capital)', 'theta capital big theta'),
  S('Lambda', 'Λ', '\\Lambda ', 'Lambda (capital)', 'lambda capital diagonal eigenvalues'),
  S('Omega', 'Ω', '\\Omega', 'Omega (capital)', 'omega capital big omega'),
  // Sets and logic
  S('in', '∈', '\\in ', 'Element of', 'in element of belongs member'),
  S('notin', '∉', '\\notin ', 'Not an element of', 'not in not element'),
  S('subset', '⊂', '\\subset ', 'Subset', 'subset'),
  S('subseteq', '⊆', '\\subseteq ', 'Subset or equal', 'subset or equal'),
  S('cup', '∪', '\\cup ', 'Union', 'union or cup'),
  S('cap', '∩', '\\cap ', 'Intersection', 'intersection and cap'),
  S('empty', '∅', '\\emptyset', 'Empty set', 'empty set null'),
  S('forall', '∀', '\\forall ', 'For all', 'for all every each'),
  S('exists', '∃', '\\exists ', 'There exists', 'there exists some'),
  S('neg', '¬', '\\neg ', 'Not', 'not negation'),
  S('land', '∧', '\\land ', 'And', 'and logical conjunction'),
  S('lor', '∨', '\\lor ', 'Or', 'or logical disjunction'),
  S('implies', '⇒', '\\Rightarrow ', 'Implies', 'implies then therefore'),
  S('iff', '⇔', '\\iff ', 'If and only if', 'if and only if iff equivalent'),
  S('set', '{x | …}', '\\{ x \\mid {} \\}', 'Set builder', 'set builder such that braces'),
  S('N', 'ℕ', '\\mathbb{N}', 'Natural numbers', 'natural numbers n integers counting'),
  S('Z', 'ℤ', '\\mathbb{Z}', 'Integers', 'integers z'),
  // Machine learning and optimisation
  S('argmin', 'argmin', '\\arg\\min_{} ', 'argmin', 'argmin minimise minimize arg min best'),
  S('argmax', 'argmax', '\\arg\\max_{} ', 'argmax', 'argmax maximise maximize arg max best'),
  S('max', 'max', '\\max ', 'max', 'max maximum'),
  S('min', 'min', '\\min ', 'min', 'min minimum'),
  S('softmax', 'softmax', '\\operatorname{softmax}({})', 'softmax', 'softmax probabilities logits'),
  S('sigmoid', 'σ(x)', '\\sigma({})', 'Sigmoid', 'sigmoid logistic activation'),
  S('relu', 'ReLU', '\\max(0, {})', 'ReLU', 'relu rectifier activation'),
  S('loss', '𝓛', '\\mathcal{L}', 'Loss', 'loss objective cost l'),
  S('update', 'θ←θ−η∇𝓛', '\\theta \\leftarrow \\theta - \\eta \\nabla \\mathcal{L}', 'Gradient descent step', 'gradient descent update step sgd'),
  S('gets', '←', '\\leftarrow ', 'Assign / update', 'assign update gets left arrow'),
  S('cos', 'cos θ', '\\cos\\theta', 'Cosine', 'cos cosine angle'),
  S('cossim', 'cos sim', '\\frac{x \\cdot y}{\\lVert x \\rVert \\lVert y \\rVert}', 'Cosine similarity', 'cosine similarity embeddings'),
  // Complexity
  S('O', 'O(n)', 'O(n)', 'Big O', 'big o complexity order runtime time'),
  S('Ologn', 'O(log n)', 'O(\\log n)', 'O(log n)', 'logarithmic big o log n binary search'),
  S('Onlogn', 'O(n log n)', 'O(n \\log n)', 'O(n log n)', 'n log n sorting big o'),
  S('On2', 'O(n²)', 'O(n^2)', 'O(n²)', 'quadratic n squared big o'),
  S('bigTheta', 'Θ(n)', '\\Theta(n)', 'Big Theta', 'big theta tight bound'),
  S('bigOmega', 'Ω(n)', '\\Omega(n)', 'Big Omega', 'big omega lower bound'),
  S('leftright', '↔', '\\leftrightarrow ', 'Two-way arrow', 'both ways two way arrow'),
]

const BY_ID = new Map(SYMBOLS.map((s) => [s.id, s]))
const pick = (...ids: string[]) => ids.map((id) => BY_ID.get(id)).filter((s): s is MathSymbol => !!s)

const COMMON = pick('frac', 'pow', 'sub', 'sqrt', 'sum', 'times', 'leq', 'geq', 'neq', 'approx', 'to', 'log')

// The symbols most used in each topic, shown above the answer box.
const BY_TOPIC: Record<string, MathSymbol[]> = {
  'math-vectors': pick('vec', 'norm', 'dot', 'Rn', 'sum', 'sub', 'T', 'perp', 'sqrt', 'theta', 'cos', 'in'),
  'math-similarity': pick('cossim', 'dot', 'norm', 'norm2', 'cos', 'theta', 'sum', 'sqrt', 'vec', 'leq', 'in', 'Rn'),
  'math-matrices': pick('matrix', 'T', 'inv', 'times', 'sub', 'sum', 'Rn', 'det', 'vec', 'circ', 'otimes', 'neq'),
  'math-linear-maps': pick('matrix', 'inv', 'rank', 'det', 'T', 'Rn', 'to', 'vec', 'in', 'perp', 'circ', 'neq'),
  'math-eigen': pick('lambda', 'Lambda', 'vec', 'inv', 'T', 'det', 'matrix', 'Sigma', 'neq', 'sub', 'norm', 'in'),
  'math-derivatives': pick('ddx', 'frac', 'pow', 'exp', 'ln', 'lim', 'to', 'Delta', 'approx', 'cdot', 'infty', 'circ'),
  'math-gradients': pick('pdx', 'nabla', 'partial', 'vec', 'T', 'frac', 'sub', 'Rn', 'theta', 'loss', 'dot', 'norm'),
  'math-optimisation': pick('update', 'nabla', 'eta', 'argmin', 'theta', 'loss', 'min', 'gets', 'pdx', 'leq', 'approx', 'lambda'),
  'math-probability': pick('P', 'given', 'cap', 'cup', 'neg', 'sum', 'frac', 'perp', 'in', 'leq', 'propto', 'approx'),
  'math-distributions': pick('E', 'Var', 'sim', 'normal', 'mu', 'sigma', 'P', 'sum', 'int', 'exp', 'lambda', 'sqrt'),
  'math-statistics': pick('bar', 'hat', 'mu', 'sigma', 'sqrt', 'frac', 'alpha', 'sim', 'normal', 'approx', 'pm', 'E'),
  'math-linear-regression': pick('hat', 'argmin', 'norm2', 'T', 'inv', 'vec', 'sum', 'epsilon', 'sim', 'beta', 'theta', 'lambda'),
  'math-information-theory': pick('H', 'KL', 'log2', 'log', 'sum', 'P', 'E', 'frac', 'given', 'geq', 'infty', 'propto'),
}

const BY_TRACK: Record<string, MathSymbol[]> = {
  maths: pick('sum', 'frac', 'pow', 'sub', 'sqrt', 'T', 'nabla', 'pdx', 'E', 'P', 'theta', 'in'),
  // Mathematics
  'mth-proof': pick('in', 'subseteq', 'forall', 'exists', 'neg', 'implies', 'iff', 'cup', 'cap', 'empty', 'neq', 'R'),
  'mth-calculus': pick('frac', 'pow', 'sqrt', 'int', 'ddx', 'lim', 'infty', 'sum', 'exp', 'ln', 'pi', 'leq'),
  'mth-linear': pick('matrix', 'vec', 'T', 'inv', 'det', 'lambda', 'Rn', 'inner', 'norm', 'sum', 'in', 'neq'),
  'mth-multivariable': pick('pdx', 'partial', 'nabla', 'int', 'vec', 'norm', 'cdot', 'frac', 'theta', 'phi', 'pi', 'pow'),
  'mth-odes': pick('ddx', 'frac', 'pow', 'exp', 'int', 'lambda', 'omega', 'ln', 'sum', 'infty', 'pi', 'cos'),
  'mth-analysis': pick('epsilon', 'delta', 'forall', 'exists', 'in', 'R', 'abs', 'leq', 'lim', 'infty', 'sum', 'subseteq'),
  'mth-algebra': pick('in', 'subseteq', 'inv', 'circ', 'equiv', 'neq', 'phi', 'forall', 'exists', 'mod', 'pow', 'to'),
  'mth-discrete': pick('binom', 'fact', 'sum', 'mod', 'equiv', 'floor', 'cup', 'cap', 'pow', 'in', 'leq', 'prod'),
  'mth-probability': pick('P', 'given', 'E', 'Var', 'Cov', 'cap', 'cup', 'sum', 'int', 'frac', 'lambda', 'normal'),
  'mth-statistics': pick('bar', 'hat', 'mu', 'sigma', 'theta', 'E', 'Var', 'sum', 'normal', 'sqrt', 'prod', 'approx'),
  dsa: pick('O', 'Ologn', 'Onlogn', 'On2', 'bigTheta', 'log2', 'floor', 'ceil', 'sum', 'pow', 'leq', 'infty'),
  'ai-eng': pick('softmax', 'sum', 'exp', 'log', 'cossim', 'dot', 'norm', 'theta', 'P', 'argmax', 'tau', 'approx'),
  mlops: pick('E', 'Var', 'hat', 'bar', 'sigma', 'mu', 'loss', 'argmin', 'eta', 'leq', 'approx', 'Delta'),
  ml: pick('E', 'Var', 'hat', 'bar', 'sigma', 'mu', 'loss', 'argmin', 'eta', 'leq', 'approx', 'Delta'),
  'data-eng': pick('sum', 'O', 'times', 'approx', 'leq', 'geq', 'pow', 'frac', 'log', 'Delta', 'to', 'in'),
  distributed: pick('O', 'approx', 'times', 'frac', 'pow', 'leq', 'geq', 'll', 'gg', 'sum', 'Delta', 'to'),
}

/** Whether answers on this topic use maths notation (it has its own symbols, or its track does). */
export function usesMaths(topic?: { id: string; track_id: string; maths?: boolean }): boolean {
  return !!topic && (!!topic.maths || topic.id in BY_TOPIC || topic.track_id in BY_TRACK)
}

/** The quick symbols for a topic: its own set, else its track's, else the common ones. */
export function symbolsFor(topic?: { id: string; track_id: string }): MathSymbol[] {
  if (!topic) return COMMON
  return BY_TOPIC[topic.id] ?? BY_TRACK[topic.track_id] ?? COMMON
}

/** Search by name, alias or LaTeX: "sum of", "sigma", "\\frac" all work. Best matches first. */
export function searchSymbols(query: string, limit = 8): MathSymbol[] {
  const q = query.trim().toLowerCase().replace(/^\\/, '')
  if (!q) return []
  const words = q.split(/\s+/)
  const scored = SYMBOLS.map((s, i) => {
    const name = s.name.toLowerCase()
    const keys = s.keys.toLowerCase()
    const hay = `${name} ${keys} ${s.id.toLowerCase()} ${s.latex.toLowerCase()}`
    let score = 0
    if (name === q || s.id.toLowerCase() === q) score = 100
    else if (name.startsWith(q)) score = 80
    else if (` ${keys} `.includes(` ${q}`)) score = 70
    else if (name.includes(q)) score = 60
    else if (words.every((w) => hay.includes(w))) score = 40
    else if (s.latex.toLowerCase().includes(q)) score = 20
    return { s, score, i }
  })
  return scored
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .slice(0, limit)
    .map((x) => x.s)
}
