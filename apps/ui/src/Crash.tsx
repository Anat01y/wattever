import { Component, type ReactNode } from 'react';
import { t } from './i18n';
import { getApp, turnOff } from './store';

/** If the interface fails, the supply may still be powering something, so an off button has to stay in reach. */
export class CrashGuard extends Component<{ children: ReactNode }, { error: unknown; result: string }> {
  override state = { error: null as unknown, result: '' };

  static getDerivedStateFromError(error: unknown) { return { error }; }

  private off = async () => {
    this.setState({ result: t('Turning off…') });
    await turnOff().catch(() => undefined);
    // Stopping a program or a charge switches off a moment later.
    for (let i = 0; i < 30 && getApp().device.snapshot?.output; i++) await new Promise((r) => setTimeout(r, 100));
    const { status, snapshot } = getApp().device;
    this.setState({ result: status === 'connected' && snapshot && !snapshot.output ? t('The output is off.') : t('Could not confirm that the output is off. Check the supply.') });
  };

  override render() {
    if (this.state.error === null) return this.props.children;
    return (
      <div className="welcome" role="alert">
        <h2>{t('WattEver ran into a problem')}</h2>
        <p>{t('The supply keeps its last settings, so its output may still be on.')}</p>
        <div className="actions">
          <button className="primary" onClick={() => void this.off()}>{t('Turn output off')}</button>
          <button onClick={() => location.reload()}>{t('Restart WattEver')}</button>
        </div>
        <p role="status">{this.state.result}</p>
        <p className="note">{t('Details: {error}', { error: String(this.state.error) })}</p>
      </div>
    );
  }
}
