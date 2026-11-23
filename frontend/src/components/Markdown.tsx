import clsx from 'clsx'
import { useContext } from 'react'
import ReactMarkdown from 'react-markdown'
import rehypeHighlight from 'rehype-highlight'
import rehypeKatex from 'rehype-katex'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import { escapeLooseDollars } from './math/dollars'
import { matricesToLatex, MathsNotation } from './math/notation'
import { MermaidDiagram } from './MermaidDiagram'
import { CopyText } from './ui'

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
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[
          rehypeKatex,
          rehypeCodeLang,
          [rehypeHighlight, { detect: true, ignoreMissing: true }],
          ...(marks?.length ? [rehypeMarks(marks)] : []),
        ]}
        components={{
          pre: ({ node, children }) => {
            const code = node?.children[0] as HNode | undefined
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
              </div>
            )
          },
          a: ({ href, children }) => (
            <a href={href} target="_blank" rel="noreferrer">
              {children}
            </a>
          ),
        }}
      >
        {escapeLooseDollars(maths ? matricesToLatex(children) : children)}
      </ReactMarkdown>
    </div>
  )
}
