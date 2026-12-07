// The tab's title: the page from the menu, or what a page is about while it's showing.
import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { useBaseTitle, useTitle } from './title'

const Shell = ({ label, children }: { label?: string; children?: React.ReactNode }) => {
  useBaseTitle(label)
  return <>{children}</>
}
const About = ({ what }: { what?: string }) => {
  useTitle(what)
  return null
}

describe('the tab title', () => {
  it('is the page, then the app', () => {
    render(<Shell label="Library" />)
    expect(document.title).toBe('Library – Personal Tutor')
  })

  it('is what the page is about once that is known, and the page again when it goes', () => {
    const { rerender } = render(<Shell label="Codebases"><About /></Shell>)
    expect(document.title).toBe('Codebases – Personal Tutor')
    rerender(<Shell label="Codebases"><About what="requests" /></Shell>)
    expect(document.title).toBe('requests – Personal Tutor')
    rerender(<Shell label="Codebases" />)
    expect(document.title).toBe('Codebases – Personal Tutor')
  })

  it('is just the app where there is nothing to name', () => {
    render(<Shell />)
    expect(document.title).toBe('Personal Tutor')
  })
})
