import React from 'react';
import { Button } from '../ui/Button.jsx';
import { Card } from '../ui/Card.jsx';

export default class AppErrorBoundary extends React.Component {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (this.state.failed) {
      return <main className="mx-auto grid min-h-[60vh] max-w-xl place-items-center px-5" role="alert"><Card className="w-full p-6 text-center"><h1 className="text-xl font-extrabold text-[var(--green)]">This page ran into a problem</h1><p className="mt-2 text-sm text-[var(--ink-muted)]">Your account and order data are unchanged. Reload Twiggy to continue.</p><Button type="button" className="mt-4" onClick={() => window.location.reload()}>Reload Twiggy</Button></Card></main>;
    }
    return this.props.children;
  }
}
