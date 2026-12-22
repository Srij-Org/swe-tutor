import Editor, { loader } from '@monaco-editor/react'
import * as monaco from 'monaco-editor/editor/editor.api'
// Colours for the languages asked for (`language` here, ChangeTaskInput's LANGUAGES): each one's grammar
// is its own small file, fetched when code in it is first opened.
import 'monaco-editor/languages/definitions/css/register'
import 'monaco-editor/languages/definitions/go/register'
import 'monaco-editor/languages/definitions/html/register'
import 'monaco-editor/languages/definitions/java/register'
import 'monaco-editor/languages/definitions/javascript/register'
import 'monaco-editor/languages/definitions/markdown/register'
import 'monaco-editor/languages/definitions/python/register'
import 'monaco-editor/languages/definitions/ruby/register'
import 'monaco-editor/languages/definitions/rust/register'
import 'monaco-editor/languages/definitions/shell/register'
import 'monaco-editor/languages/definitions/sql/register'
import 'monaco-editor/languages/definitions/typescript/register'
import 'monaco-editor/languages/definitions/yaml/register'
import editorWorker from 'monaco-editor/editor/editor.worker?worker'
import { useEffect, useState } from 'react'
import { isLight } from '../theme'
import { LEAVE_ANSWER } from './ui'

// Bundle Monaco locally (its core, without the language services) instead of loading it from a CDN.
self.MonacoEnvironment = { getWorker: () => new editorWorker() }
loader.config({ monaco })
// It works out where the caret goes from the width of a letter, so again once the app's font is in.
void document.fonts?.load('14px "Geist Mono Variable"').then(() => monaco.editor.remeasureFonts())

// Editor themes: charcoal for Ember, paper for Ash, with code in full colour (index.css has the same
// colours for highlighted code in lessons and the code viewer).
monaco.editor.defineTheme('ember', {
  base: 'vs-dark',
  inherit: true,
  rules: [
    { token: 'comment', foreground: '7f848e', fontStyle: 'italic' },
    { token: 'keyword', foreground: 'c678dd' },
    { token: 'string', foreground: '98c379' },
    { token: 'number', foreground: 'd19a66' },
    { token: 'type', foreground: '56b6c2' },
    { token: 'identifier', foreground: 'f3e3d6' },
    { token: 'delimiter', foreground: 'c9a99a' },
  ],
  colors: {
    'editor.background': '#110e0d',
    'editor.foreground': '#f3e3d6',
    'editorLineNumber.foreground': '#5c4038',
    'editorLineNumber.activeForeground': '#ffae3d',
    'editorCursor.foreground': '#ff4f32',
    'editor.selectionBackground': '#6b241866',
    'editor.inactiveSelectionBackground': '#6b241833',
    'editor.lineHighlightBackground': '#1e1312',
    'editorIndentGuide.background1': '#2e1c1a',
    'editorWidget.background': '#1e1312',
    'editorWidget.border': '#2e1c1a',
    'editorSuggestWidget.selectedBackground': '#3a1712',
    'editorBracketMatch.border': '#ff8f3d',
    'scrollbarSlider.background': '#ffffff14',
  },
})
monaco.editor.defineTheme('ember-light', {
  base: 'vs',
  inherit: true,
  rules: [
    { token: 'comment', foreground: '6b6460', fontStyle: 'italic' },
    { token: 'keyword', foreground: '8a2fb0' },
    { token: 'string', foreground: '3d7020' },
    { token: 'number', foreground: 'a04800' },
    { token: 'type', foreground: '0b6b75' },
    { token: 'identifier', foreground: '1d1916' },
    { token: 'delimiter', foreground: '6b625b' },
  ],
  colors: {
    'editor.background': '#e8e2db',
    'editor.foreground': '#1d1916',
    'editorLineNumber.foreground': '#b3a89e',
    'editorLineNumber.activeForeground': '#b4441c',
    'editorCursor.foreground': '#b4441c',
    'editor.selectionBackground': '#d8a98e88',
    'editor.inactiveSelectionBackground': '#d8a98e44',
    'editor.lineHighlightBackground': '#e0d9d1',
    'editorIndentGuide.background1': '#d6cdc4',
    'editorWidget.background': '#efebe6',
    'editorWidget.border': '#d8d0c7',
    'editorSuggestWidget.selectedBackground': '#ead9cf',
    'editorBracketMatch.border': '#b4441c',
    'scrollbarSlider.background': '#1d191614',
  },
})

/** Whether the light palette is showing, following Settings as it changes. */
function useLightTheme() {
  const [light, setLight] = useState(isLight)
  useEffect(() => {
    const on = () => setLight(isLight())
    window.addEventListener('tutor:theme', on)
    return () => window.removeEventListener('tutor:theme', on)
  }, [])
  return light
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
  const light = useLightTheme()
  return (
    <div className="overflow-hidden rounded-lg border border-border">
      <Editor
        height={height}
        language={language}
        theme={light ? 'ember-light' : 'ember'}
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
          ariaLabel: 'Your code',
          minimap: { enabled: false },
          fontFamily: 'var(--font-mono)', // the app's own, as code everywhere else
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
