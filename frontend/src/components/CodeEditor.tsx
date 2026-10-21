import Editor, { loader } from '@monaco-editor/react'
import * as monaco from 'monaco-editor/editor/editor.api'
import 'monaco-editor/languages/definitions/python/register'
import editorWorker from 'monaco-editor/editor/editor.worker?worker'
import { useEffect, useState } from 'react'
import { LEAVE_ANSWER } from './ui'

// Bundle Monaco locally (core + Python only) instead of loading it from a CDN.
self.MonacoEnvironment = { getWorker: () => new editorWorker() }
loader.config({ monaco })

function usePrefersDark() {
  const query = '(prefers-color-scheme: dark)'
  const [dark, setDark] = useState(() => window.matchMedia(query).matches)
  useEffect(() => {
    const mq = window.matchMedia(query)
    const on = (e: MediaQueryListEvent) => setDark(e.matches)
    mq.addEventListener('change', on)
    return () => mq.removeEventListener('change', on)
  }, [])
  return dark
}

export default function CodeEditor({
  value,
  onChange,
  height = 320,
  readOnly = false,
  language = 'python',
}: {
  value: string
  onChange?: (v: string) => void
  height?: number | string
  readOnly?: boolean
  language?: string
}) {
  const dark = usePrefersDark()
  return (
    <div className="overflow-hidden rounded-lg border border-border">
      <Editor
        height={height}
        language={language}
        theme={dark ? 'vs-dark' : 'vs'}
        value={value}
        onChange={(v) => onChange?.(v ?? '')}
        onMount={(editor) => {
          // ⌘↵ / Ctrl+↵ leaves the editor, so a session's keys (1-4 to submit) work again.
          editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => {
            ;(document.activeElement as HTMLElement | null)?.blur()
            window.dispatchEvent(new Event(LEAVE_ANSWER))
          })
        }}
        options={{
          readOnly,
          minimap: { enabled: false },
          fontSize: 14,
          tabSize: 4,
          insertSpaces: true,
          scrollBeyondLastLine: false,
          automaticLayout: true,
          padding: { top: 12 },
          renderLineHighlight: 'none',
          lineNumbersMinChars: 3,
        }}
      />
    </div>
  )
}
