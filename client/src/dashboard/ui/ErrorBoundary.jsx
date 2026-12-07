import { Component } from 'react';
import { useT } from '../lib/i18n.js';
import { useDash } from '../lib/context.js';
import { isChunkError, reportError } from '../lib/errors.js';
import { Button, Empty } from './kit.jsx';

// UX-12: a screen that crashes shows this instead of a blank page, and the crash is reported (SUP-05).
// `resetKey` (the path) clears it when the seller moves to another page.
export class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null, key: props.resetKey };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  static getDerivedStateFromProps(props, state) {
    return props.resetKey !== state.key ? { error: null, key: props.resetKey } : null;
  }

  componentDidCatch(error, info) {
    reportError('crash', error, { component: info?.componentStack });
  }

  render() {
    if (!this.state.error) return this.props.children;
    return <CrashState error={this.state.error} onRetry={() => this.setState({ error: null })} />;
  }
}

function CrashState({ error, onRetry }) {
  const t = useT();
  const support = useDash()?.me?.support?.email ?? 'info@heyquicky.com';
  // After a deploy the old screen files are gone: a reload picks up the new version.
  const stale = isChunkError(error);
  return (
    <Empty icon="alert" tone={stale ? 'yellow' : 'red'} title={t(stale ? 'state.crash.newTitle' : 'state.crash.title')}
      actions={<>
        <Button variant="primary" onClick={() => window.location.reload()}>{t('state.crash.reload')}</Button>
        {!stale && <Button onClick={onRetry}>{t('state.error.retry')}</Button>}
        {!stale && <Button onClick={() => window.open(`mailto:${support}?subject=${encodeURIComponent(`A page crashed: ${window.location.pathname}`)}`)}>{t('state.error.contact')}</Button>}
      </>}>
      {t(stale ? 'state.crash.newBody' : 'state.crash.body')}
      <small className="error-code">{t('state.crash.code', { time: new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) })}</small>
    </Empty>
  );
}
