import clsx from 'clsx'
import { memo, useContext } from 'react'
import ReactMarkdown, { type Components, type Options } from 'react-markdown'
import rehypeHighlight from 'rehype-highlight'
import rehypeKatex from 'rehype-katex'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import { escapeLooseDollars } from './math/dollars'
import { matricesToLatex, MathsNotation } from './math/notation'
import { MermaidDiagram } from './MermaidDiagram'
import { CopyText } from './ui'

/** The className for a few words of Markdown (a `name` in code, say) in the middle of a line. */
export const INLINE = 'prose-sm! inline [&_p]:inline [&_p]:my-0'

/** A phrase to mark in the rendered text (e.g. an idea a question relies on). */
export type Mark = { text: string; key: string; active: boolean }

type HNode = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: HNode[] }

/** Rehype plugin, run before highlighting (which guesses a language for unlabelled blocks): keep the
 * language a code block was written with, to label it. */
function rehypeCodeLang() {
  return (tree: HNode) => {
    const walk = (node: HNode) => {
      if (node.tagName === 'code') {
        const lang = /language-([\w+#.-]+)/.exec(String(node.properties?.className ?? ''))?.[1]
        if (lang) node.properties = { ...node.properties, dataLang: lang }
      }
      node.children?.forEach(walk)
    }
    walk(tree)
  }
}

const textOf = (n: HNode | undefined): string => (n?.type === 'text' ? (n.value ?? '') : (n?.children ?? []).map(textOf).join(''))
const codeOf = (pre: HNode | undefined) =>
  pre?.tagName === 'pre' && pre.children?.[0]?.tagName === 'code' ? pre.children[0] : undefined
const hasLang = (code: HNode | undefined, lang: string) =>
  String(code?.properties?.className ?? '').split(/[\s,]+/).includes(`language-${lang}`)

/** Rehype plugin, run before highlighting: an `explain` block written straight after a code block is
 * that code's walkthrough. Its text moves onto the code block's `pre` (`dataExplain`) and the block
 * goes; an `explain` block with no code before it is kept as a plain note (`dataNote`). */
function rehypeCodeNotes() {
  return (tree: HNode) => {
    const walk = (node: HNode) => {
      const kids = node.children
      if (!kids) return
      for (let i = 0; i < kids.length; i++) {
        const code = codeOf(kids[i])
        if (!hasLang(code, 'explain')) {
          walk(kids[i])
          continue
        }
        // A blank line before "What it shows:", or markdown folds it into the list item above.
        const text = textOf(code).replace(/\n$/, '').replace(/\n+(?=What it shows:)/g, '\n\n')
        let j = i - 1
        while (j >= 0 && kids[j].type === 'text' && !(kids[j].value ?? '').trim()) j--
        const prev = j >= 0 ? kids[j] : undefined
        const prevCode = codeOf(prev)
        if (prev && prevCode && !hasLang(prevCode, 'mermaid') && !hasLang(prevCode, 'explain') && !prev.properties?.dataExplain) {
          prev.properties = { ...prev.properties, dataExplain: text }
          kids.splice(i, 1)
          i--
        } else {
          kids[i].properties = { ...kids[i].properties, dataNote: text }
        }
      }
    }
    walk(tree)
  }
}


/** Rehype plugin: wrap the first occurrence of each phrase in a <mark>, outside code and maths. */
function rehypeMarks(marks: Mark[]) {
  return () => (tree: HNode) => {
    const todo = [...marks].filter((m) => m.text.trim()).sort((a, b) => b.text.length - a.text.length)
    const skip = (n: HNode) => {
      const cls = String(n.properties?.className ?? '')
      return n.tagName === 'code' || n.tagName === 'pre' || n.tagName === 'mark' || cls.includes('katex')
    }
    const walk = (node: HNode) => {
      if (!node.children || skip(node)) return
      for (let i = 0; i < node.children.length; i++) {
        const child = node.children[i]
        if (child.type !== 'text') {
          walk(child)
          continue
        }
        const value = child.value ?? ''
        const m = todo.find((x) => value.includes(x.text))
        if (!m) continue
        todo.splice(todo.indexOf(m), 1)
        const at = value.indexOf(m.text)
        const mark: HNode = {
          type: 'element',
          tagName: 'mark',
          properties: { className: ['concept-mark', ...(m.active ? ['is-active'] : [])], dataConcept: m.key },
          children: [{ type: 'text', value: m.text }],
        }
        node.children.splice(
          i,
          1,
          ...[{ type: 'text', value: value.slice(0, at) }, mark, { type: 'text', value: value.slice(at + m.text.length) }],
        )
        i += 1 // continue after the mark (the remaining text may hold other phrases)
      }
    }
    walk(tree)
  }
}

/** A code block: its language, Copy, and its walkthrough folded underneath. A diagram is drawn instead. */
const CodeBlock: Components['pre'] = ({ node, children }) => {
  const code = node?.children[0] as HNode | undefined
  const note = node?.properties?.dataNote
  if (typeof note === 'string') return <Markdown className="code-note">{note}</Markdown>
  const explain = node?.properties?.dataExplain
  if (code?.tagName === 'code' && String(code.properties?.className ?? '').includes('language-mermaid')) {
    return <MermaidDiagram code={(code.children ?? []).map((c) => c.value ?? '').join('')} />
  }
  if (code?.tagName !== 'code') return <pre>{children}</pre>
  const lang = code.properties?.dataLang
  return (
    <div className="code-block">
      <div className="code-block-bar">
        <span>{typeof lang === 'string' ? lang : ''}</span>
        <CopyText text={textOf(code).replace(/\n$/, '')} />
      </div>
      <pre>{children}</pre>
      {typeof explain === 'string' && (
        <details className="code-explain">
          <summary>What this code does</summary>
          <Markdown className="code-explain-body">{explain}</Markdown>
        </details>
      )}
    </div>
  )
}

const NewTab: Components['a'] = ({ href, children }) => (
  <a href={href} target="_blank" rel="noreferrer">
    {children}
  </a>
)

// Made once: React keeps a block (and an opened walkthrough) only while its component stays the same one.
const COMPONENTS: Components = { pre: CodeBlock, a: NewTab }
const REMARK: Options['remarkPlugins'] = [remarkGfm, remarkMath]
const REHYPE: NonNullable<Options['rehypePlugins']> = [
  rehypeKatex,
  rehypeCodeNotes,
  rehypeCodeLang,
  [rehypeHighlight, { detect: true, ignoreMissing: true }],
]

/** The text itself, laid out again only when it or its marks change: the page around it draws on
 * every key typed in an answer. */
const Laid = memo(
  function Laid({ text, maths, marks }: { text: string; maths: boolean; marks: Mark[] }) {
    return (
      <ReactMarkdown remarkPlugins={REMARK} rehypePlugins={marks.length ? [...REHYPE, rehypeMarks(marks)] : REHYPE} components={COMPONENTS}>
        {escapeLooseDollars(maths ? matricesToLatex(text) : text)}
      </ReactMarkdown>
    )
  },
  (was, now) => was.text === now.text && was.maths === now.maths && JSON.stringify(was.marks) === JSON.stringify(now.marks),
)

const NO_MARKS: Mark[] = []

export function Markdown({
  children,
  className,
  marks,
  onMarkClick,
}: {
  children: string
  className?: string
  marks?: Mark[]
  onMarkClick?: (key: string) => void
}) {
  const maths = useContext(MathsNotation)
  return (
    <div
      className={clsx('prose prose-sm prose-tutor sm:prose-base', className)}
      onClick={(e) => {
        const key = (e.target as HTMLElement).closest('mark[data-concept]')?.getAttribute('data-concept')
        if (key && onMarkClick) onMarkClick(key)
      }}
    >
      <Laid text={children} maths={maths} marks={marks ?? NO_MARKS} />
    </div>
  )
}
