import { useEffect, useId, useState } from 'react'
import { token } from './Ambience'

/** A Mermaid diagram from a lesson (```mermaid block), drawn the way Obsidian draws it in the vault.
 * Mermaid is large, so it loads only when a lesson has a diagram. If the diagram doesn't parse,
 * its source is shown instead: the lesson still reads. `typing`: you're writing it now, so a
 * half-typed line keeps the last drawing that worked, and says so. */
export function MermaidDiagram({ code, typing = false }: { code: string; typing?: boolean }) {
  const id = `mermaid-${useId().replace(/[^a-zA-Z0-9]/g, '')}`
  const [svg, setSvg] = useState<string | null>(null)
  // The text that couldn't be drawn: the next text gets its own try.
  const [unreadable, setUnreadable] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    // Drawn in the app's own colours (Ember: warm, no blue), read from its tokens.
    const themeVariables = {
      darkMode: document.documentElement.dataset.theme !== 'light',
      background: token('--bg'),
      primaryColor: token('--surface-2'),
      primaryTextColor: token('--text'),
      primaryBorderColor: token('--accent'),
      secondaryColor: token('--accent-soft'),
      tertiaryColor: token('--surface'),
      lineColor: token('--muted'),
      textColor: token('--text'),
      noteBkgColor: token('--warn-soft'),
      noteTextColor: token('--text'),
      fontFamily: 'Geist Variable, Geist, ui-sans-serif, system-ui, sans-serif',
    }
    import('mermaid')
      .then(async ({ default: mermaid }) => {
        mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'base', themeVariables })
        const { svg } = await mermaid.render(id, code)
        if (cancelled) return
        setSvg(svg)
        setUnreadable(null)
      })
      .catch(() => {
        document.getElementById(`d${id}`)?.remove() // mermaid leaves its error drawing in the page
        if (!cancelled) setUnreadable(code)
      })
    return () => {
      cancelled = true
    }
  }, [code, id])

  const failed = unreadable === code
  if (svg === null || (failed && !typing)) {
    return (
      <pre className={failed ? '' : 'opacity-60'}>
        <code>{code}</code>
      </pre>
    )
  }
  return (
    <>
      <div className="not-prose my-4 flex justify-center overflow-x-auto" dangerouslySetInnerHTML={{ __html: svg }} />
      {failed && <p className="text-xs text-muted">The text can’t be drawn yet: this is the last version that worked.</p>}
    </>
  )
}
