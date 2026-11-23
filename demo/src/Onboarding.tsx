import { useState } from 'react';
import { requestSu68Preview, type HidChooser } from './hidIdentity';

export type StudioMode = 'test' | 'hid-selected';

export function Onboarding({ onEnter }: { onEnter: (mode: StudioMode) => void }) {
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
      else setMessage('The selection did not expose the expected SU68 settings collection (report 0x04). Reconnect your SU68 over USB and select it again, or continue in test mode.');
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
      <p className="muted">Plug in your SU68 over USB and select it in your Chromium browser. Selection grants permission only. Reading a snapshot or page opens the verified settings interface; every live write is one verified transaction with complete readback, applied in RAM until you save it. Close MMPanel first. Studio does not update firmware.</p>
      <div className="welcome-actions">
        <button className="primary" type="button" disabled={!hid || pending} onClick={selectDevice}>{pending ? 'Waiting for Chrome…' : 'Request HID permission'}</button>
        <button className="quiet" type="button" disabled={pending} onClick={() => onEnter('test')}>Continue in test mode</button>
      </div>
      <p className="status" role="status">{hid ? message : 'Use Chrome on HTTPS or localhost for WebHID.'}</p>
    </section>
  </main>;
}
