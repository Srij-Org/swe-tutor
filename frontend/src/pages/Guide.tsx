// How to use it well (/guide): each part of the tutor, how to use it, and (folded) why it works. The
// sections are data (guide/sections.ts); "Why?" links beside features open one here (/guide#<id>).
import { ChevronRight, Lightbulb } from 'lucide-react'
import { useEffect } from 'react'
import { useLocation } from 'react-router'
import { Fold } from '../components/Fold'
import { useFeatures } from '../components/nav'
import { Card, PAGE_NARROW, PageHeader, Segmented } from '../components/ui'
import { markGuideSeen, SECTIONS, type GuideSection } from '../guide/sections'
import { useKept } from '../kept'
import { useCurrentSubject } from '../subject'

/** The sections for the subject you're in: ones for a style (theory, problems) in a subject of that style, feature ones where it
 * has that feature (all of them until the server says). */
export function useGuideSections(): GuideSection[] {
  const shows = useFeatures()
  const { subject, active } = useCurrentSubject()
  const styled = (style: string) => (subject ? subject.style === style : !active.length || active.some((s) => s.style === style))
  return SECTIONS.filter((s) => shows(s) && (!s.style || styled(s.style)))
}

export function GuidePage() {
  const { hash } = useLocation()
  const target = decodeURIComponent(hash.slice(1))
  const sections = useGuideSections()
  const [scope, setScope] = useKept<'start' | 'all'>('scope', SECTIONS.find((s) => s.id === target && !s.start) ? 'all' : 'start')
  const [went, setWent] = useKept('went', '')
  const shown = scope === 'start' ? sections.filter((s) => s.start) : sections

  useEffect(markGuideSeen, [])

  // A "Why?" link opens its section: scrolled to, with its why unfolded. (Not on coming Back: you'd read on from there.)
  useEffect(() => {
    if (!target || went === target) return
    document.getElementById(target)?.scrollIntoView?.({ block: 'start' })
    setWent(target)
  }, [target, went, setWent])

  return (
    <div className={PAGE_NARROW}>
      <PageHeader
        icon={Lightbulb}
        title="How to use it well"
        subtitle="What each part of the tutor is for, how to get the most from it, and why it works. Each “Why it works” opens the research behind it, in plain words."
        actions={
          <Segmented
            size="sm"
            label="Which sections"
            value={scope}
            onChange={setScope}
            options={[
              { value: 'start', label: 'Getting started' },
              { value: 'all', label: 'Every feature' },
            ]}
          />
        }
      />
      <div className="space-y-4">
        {shown.map((s) => (
          <Card key={s.id}>
            <section id={s.id} aria-labelledby={`${s.id}-title`} className="scroll-mt-6">
              <h2 id={`${s.id}-title`} className="font-medium">
                {s.title}
              </h2>
              <p className="mt-1.5 text-sm">{s.how}</p>
              <Fold key={s.id === target ? 'why' : ''} name={s.id} className="group mt-3 border-t border-border pt-3" open={s.id === target}>
                <summary className="flex cursor-pointer list-none items-center gap-1.5 text-sm text-accent">
                  <ChevronRight className="h-4 w-4 transition-transform duration-150 group-open:rotate-90" aria-hidden />
                  Why it works
                </summary>
                <p className="mt-2 text-sm text-muted">{s.why}</p>
                {s.source && <p className="mt-1.5 text-compact text-faint">{s.source}</p>}
              </Fold>
            </section>
          </Card>
        ))}
      </div>
      {scope === 'start' && (
        <p className="mt-6 text-sm text-muted">
          That&rsquo;s the essentials.{' '}
          <button type="button" className="text-accent underline" onClick={() => setScope('all')}>
            See every feature
          </button>
        </p>
      )}
    </div>
  )
}
