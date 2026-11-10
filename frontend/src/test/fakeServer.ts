// A faked server for component tests: fetch answers from the first route whose pattern matches the
// URL (anything else gets []), and every request is kept with its JSON body.
import { vi } from 'vitest'

type Handler = (body: Record<string, unknown> | undefined, url: string) => unknown

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

export function fakeServer(routes: [RegExp, Handler][] = []) {
  const requests: { url: string; body: Record<string, unknown> | undefined }[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined
    requests.push({ url, body })
    const hit = routes.find(([re]) => re.test(url))
    const out = hit ? await hit[1](body, url) : []
    return out instanceof Response ? out : json(out)
  }))
  return {
    routes,
    requests,
    /** The bodies sent to URLs matching this. */
    sent: (re: RegExp) => requests.filter((r) => re.test(r.url)).map((r) => r.body ?? {}),
  }
}
