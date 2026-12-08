import { useState } from 'react';
import { requestSu68Preview, type HidChooser } from './hidIdentity';

export type StudioMode = 'test' | 'hid-selected';

// `alerts`: what Studio still has to say after the UI Disconnect (an interrupted calibration, an
// operation whose outcome is unknown); they stay in Studio's alert list after Connect too.
// `returns`: Studio sent the user here by itself (the keyboard is not shown and nothing more is read
// by itself): plugging the keyboard in is enough, it is read when it appears.
export function Onboarding({ onEnter, alerts = [], returns = false }: { onEnter: (mode: StudioMode) => void; alerts?: readonly string[]; returns?: boolean }) {
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  const hid = window.isSecureContext ? (navigator as Navigator & { hid?: HidChooser }).hid : undefined;

  async function selectDevice() {
    if (!hid) return;
    setPending(true);
    setMessage('');
    try {
      const result = await requestSu68Preview(hid);
      if (result === 'selected') onEnter('hid-selected');
      else if (result === 'empty') setMessage('No device selected. Check the USB connection and try again, or continue in test mode.');
      else setMessage('That device is not an SU68 settings interface. Reconnect the SU68 over USB and select it again, or continue in test mode.');
    } catch (error) {
      const name = error instanceof DOMException ? error.name : '';
      if (name === 'NotFoundError' || name === 'AbortError') setMessage('No device selected.');
      else if (name === 'SecurityError' || name === 'NotAllowedError') setMessage('Chrome did not grant HID access. Check site permissions.');
      else setMessage('Could not show the HID device picker. Try again.');
    } finally {
      setPending(false);
    }
  }

  return <main className="onboarding">
    <section className="surface welcome" aria-labelledby="welcome-title">
      <span className="brand-mark" aria-hidden="true">S</span>
      <p className="kicker">SU68 Studio</p>
      <h1 id="welcome-title">Connect your keyboard</h1>
      <p className="muted">{returns
        ? 'Plug in your SU68 over USB and close MMPanel: Studio reads it when it appears. Or select the keyboard. Test mode works without a keyboard.'
        : 'Plug in your SU68 over USB, close MMPanel, then select the keyboard. Test mode works without a keyboard.'}</p>
      <div className="welcome-actions">
        <button className="primary" type="button" disabled={!hid || pending} onClick={selectDevice}>{pending ? 'Waiting for Chrome…' : 'Request HID permission'}</button>
        <button className="quiet" type="button" disabled={pending} onClick={() => onEnter('test')}>Continue in test mode</button>
      </div>
      {alerts.map(text => <p className="status alert-text" role="alert" key={text}>{text}</p>)}
      <p className="status" role="status">{hid ? message : 'Use Chrome on HTTPS or localhost for WebHID.'}</p>
    </section>
  </main>;
}
