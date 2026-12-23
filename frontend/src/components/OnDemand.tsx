import { Component, Suspense, type ReactNode } from 'react'
import { Button, ErrorBox } from './ui'

/** Round a part whose code is fetched when it's first shown (the code editor): `waiting` holds its place until
 * then. If it can't be had, only this part says so: the page round it stays, with what you've typed. */
export class OnDemand extends Component<{ waiting: ReactNode; children: ReactNode }, { error: unknown }> {
  state = { error: null as unknown }

  static getDerivedStateFromError = (error: unknown) => ({ error })

  render() {
    if (this.state.error === null) return <Suspense fallback={this.props.waiting}>{this.props.children}</Suspense>
    return (
      <ErrorBox error={this.state.error}>
        <Button size="sm" className="mt-3" onClick={() => window.location.reload()}>
          Reload
        </Button>
      </ErrorBox>
    )
  }
}
