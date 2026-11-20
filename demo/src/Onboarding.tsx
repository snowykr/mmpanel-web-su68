import { useState } from 'react';

type HidChooser = { requestDevice: (options: { filters: [] }) => Promise<readonly unknown[]> };
export type StudioMode = 'test' | 'hid-selected';

export function Onboarding({ onEnter }: { onEnter: (mode: StudioMode) => void }) {
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  const supported = window.isSecureContext && 'hid' in navigator;

  async function selectDevice() {
    setPending(true);
    setMessage('');
    try {
      const hid = (navigator as Navigator & { hid?: HidChooser }).hid;
      if (!hid) {
        setMessage('WebHID is not available in this browser.');
        return;
      }
      // No SU68 VID/PID or usage has been verified. Request permission only; do not open a device.
      const devices = await hid.requestDevice({ filters: [] });
      if (devices.length) onEnter('hid-selected');
      else setMessage('No device selected.');
    } catch (error) {
      const name = error instanceof DOMException ? error.name : '';
      if (name === 'NotFoundError' || name === 'AbortError') setMessage('No device selected.');
      else if (name === 'SecurityError' || name === 'NotAllowedError') setMessage('Chrome did not grant HID access. Check site permissions.');
      else setMessage('Could not open the HID device picker. Try again.');
    } finally {
      setPending(false);
    }
  }

  return <main className="onboarding">
    <section className="surface welcome" aria-labelledby="welcome-title">
      <span className="brand-mark" aria-hidden="true">S</span>
      <p className="kicker">SU68 Studio</p>
      <h1 id="welcome-title">Connect your keyboard</h1>
      <p className="muted">Plug in your SU68 over USB and select it in Chrome.</p>
      <div className="welcome-actions">
        <button className="primary" type="button" disabled={!supported || pending} onClick={selectDevice}>{pending ? 'Waiting for Chrome…' : 'Connect keyboard'}</button>
        <button className="quiet" type="button" disabled={pending} onClick={() => onEnter('test')}>Continue in test mode</button>
      </div>
      <p className="status" role="status">{supported ? message : 'Use Chrome on HTTPS or localhost for WebHID.'}</p>
    </section>
  </main>;
}
