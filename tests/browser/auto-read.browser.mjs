import assert from 'node:assert/strict';
import { bases } from '../fixtures/j2w68-hardware.mjs';
import { auxLighting } from '../fixtures/j2w68-aux-lighting.mjs';
import { createFakeSu68 } from '../fixtures/fake-su68-hid.mjs';

// Studio reads the keyboard by itself (`?autoread=1`; the runner turns automatic
// reads off for every other check). The simulated SU68
// (tests/fixtures/fake-su68-hid.mjs) is already granted, as after a first
// "Request HID permission", and is installed before navigation. No hardware.
//
// open:       the page opens Studio straight away (no connect screen) and reads
//             the keyboard once: firmware 1.5.7, bank M1, one DEV_INFO read, no
//             settings frame.
// replug:     the cable is unplugged; a connect event while it is away (stale)
//             reads nothing and shows no alert, nor does one whose keyboard leaves
//             between the presence check and the read (no chooser); plugged back in
//             (with a second connect event in the same tick), Studio reads the
//             returning keyboard once by itself, again without a settings frame.
// disconnect: the UI Disconnect returns to the connect screen; a replug and a
//             focus read nothing; Request HID permission (the chooser) connects and
//             reads; Continue in test mode from there reads nothing.
// disconnectWrite: the UI Disconnect while a write is being sent: the connect screen shows that its
//             outcome is unknown.
// unplugWrite: the keyboard unplugged while a write is being sent, with nothing unsaved: the
//             connect screen shows that its outcome is unknown, and the alert stays through the
//             read of the returning keyboard (no read tells which keyboard returned).
// fps:        FPS Enhance off (the keyboard disconnects after 30 ms and returns
//             300 ms later, while the reboot is still being verified): the read
//             it asks for follows the reboot, one full read of the keyboard, and
//             the only settings frame is the FPS frame.
// bank:       the M3 tab shows M3 from the full read on open, with no Read M3
//             button and no frame; a write from it is verified, and its unsaved
//             entry survives switching to M1 and back, the board shows the new
//             value, and Save M3 from that snapshot is confirmed.
// afterFail:  a magnetic write on M3 that also changes M1 is not confirmed: the
//             keyboard is read again by itself (once), without another settings
//             frame. A read that then fails offers "Read again"; the next automatic
//             read clears that alert.
// saveThrows: auto-save on too; the automatic Save M1 fails to send: the
//             automatic read that follows keeps the "did not complete" alert and
//             the auto-save hold, and the save is not sent again.
// saveUnconfirmed: the same with a save that is sent but not confirmed: one
//             save frame, the alert and the hold stay after the automatic read.
// focus:      returning to the window reads the keyboard again: a Backlight tile
//             picked but not applied holds the read until the pick is gone; a
//             change made on the keyboard meanwhile (active bank M2) shows after
//             the tab is shown again; a second return within 3 s reads nothing;
//             one while a value is being edited reads when the edit ends; focus
//             and visibilitychange together read once; a press right after focus
//             postpones the read; a click that writes goes first, then one full read;
//             leaving again before the read (hidden, or blur) cancels it.
// focusSave:  auto-save on: an edit, then a return to the window inside the quiet
//             period: the read runs and the save goes out once afterwards.
// focusSlow:  a read on open that outlasts the 3 s interval (one report held
//             4 s): a return to the window during it adds no second read.
// retry:      the read on open fails (a send rejects); about 3 s later Studio
//             retries once by itself and reads the keyboard. A read that keeps
//             failing is retried once and then left; another device leaving does
//             not cancel the retry.
// retryHidden: hidden when the retry is due: nothing runs or is spent; back in
//             view, the failing read arms a new retry, which reads the keyboard.
// retryOverlap: a full read (from a connect) runs when the retry is due and
//             succeeds: no read follows it.
// retryJoined: the read on open fails, then a later one; a connect event starts a slow presence check
//             that the retry joins when it falls due: the read that follows keeps the retry's
//             mark, so its failure arms no other.
// retryCoalesced: as retryQueued, but a connect event also queues a read behind the write after the
//             retry was deferred: that one read stands for the retry and keeps its mark.
// retryQueued: a slow write runs when a retry is due: the retry runs when the write
//             ends, still marked as the retry, so its failure arms no other.
// retryBlur:  the same, with the window left (blur, the tab still visible) after the
//             retry was deferred: the retry is suspended; while away nothing is read.
// retryQuickReturn: a full read fails, the window is left and back within the focus
//             interval: the return runs the suspended retry (once, still marked).
// retryDoubleLeave: as retryQuickReturn, but the leave is a blur followed by the tab hidden (both
//             events leave): the second leave keeps the suspended retry, and the return runs it.
// retryPresenceHidden: the tab is hidden while the retry's presence check is
//             pending: no read starts.
// early:      Studio opens, but the keyboard leaves before its first read; it returns
//             while the tab is hidden (not read);
//             a return within 3 s of opening reads it (no full read yet, so no interval).
// off:        with `?autoread=0` the connect screen is shown and nothing is read.
export async function verifyAutoRead(page, url) {
  const open = await run(page, url, 'open');
  assert.deepEqual(open, { onboarding: false, firmware: '1.5.7', bank: 'M1', versionReads: 1, writes: [], readButtons: [false, 0], flashed: false },
    'a granted keyboard opens Studio and is read once, with no settings frame');
  const replug = await run(page, url, 'replug');
  assert.deepEqual(replug, { unplugged: [0, true, true], stale: [0, 1, true], race: [0, 0, true], versionReads: 2, writes: [], firmware: '1.5.7', hidden: [0, 1], back: [true, true] },
    'an unplug with nothing unsaved shows the connect screen and a status line, no alert; a stale connect event reads nothing; the returning keyboard is read once by itself, which leaves the connect screen and clears the line');
  const disconnect = await run(page, url, 'disconnect');
  assert.deepEqual(disconnect, { screen: [true, true], afterDisconnect: [1, true], afterConnect: [2, '1.5.7', true], testMode: [2, true], writes: [] },
    'the UI Disconnect returns to the connect screen; nothing is read until the user connects again');
  const retryJoined = await run(page, url, 'retryJoined');
  assert.deepEqual(retryJoined, { joined: true, failedFullReads: 2, writes: 0 }, 'a retry joining a presence check keeps its mark: the read that follows arms no other retry');
  const disconnectWrite = await run(page, url, 'disconnectWrite');
  assert.equal(disconnectWrite.writes, 1, 'one frame, never resent');
  assert.equal(disconnectWrite.alerts.length, 1, `one alert on the connect screen (${disconnectWrite.alerts})`);
  assert.match(disconnectWrite.alerts[0], /: outcome unknown \(Disconnect was pressed while it was in progress\)\. Read this keyboard again before using another one\./);
  assert.deepEqual(disconnectWrite.after, [], 'the read of that keyboard after Connect settles the alert');
  const unplugWrite = await run(page, url, 'unplugWrite');
  assert.equal(unplugWrite.writes, 1, 'one frame, never resent');
  assert.equal(unplugWrite.alerts.length, 1, `one alert on the connect screen (${unplugWrite.alerts})`);
  assert.match(unplugWrite.alerts[0], /^Back Light off: outcome unknown \(the keyboard disconnected while it was in progress\)\. Unsaved RAM edits/);
  assert.equal(unplugWrite.reads, 1, 'the returning keyboard is read once by itself');
  assert.equal(unplugWrite.after.length, 1, 'the alert stays through that read');
  const fps = await run(page, url, 'fps');
  assert.equal(fps.writes.length, 1, 'only the FPS Enhance frame');
  assert.match(fps.writes[0], /^0802/);
  assert.match(fps.note, /FPS Enhance 0: the keyboard saved DEV_INIT and rebooted/);
  // The reboot reads DEV_INIT itself; each page below is read exactly once, by the one full read that follows.
  for (const selector of [0x19, 0x1a, 0x1b, 0x18, 0x07, 0x08]) {
    assert.equal(fps.readAfter.filter(page => page === selector).length, 1, `page ${selector} read once after the reboot (${fps.readAfter})`);
  }
  const bank = await run(page, url, 'bank');
  assert.deepEqual(bank, { readButton: false, editor: true, requests: 0, writes: [], verified: true, value: '0.950', unsavedKept: true, saved: true, frames: ['0831', '08cb'] },
    'another bank is shown from the full read with no frame, a write from it is verified, and its unsaved entry stays');
  const afterFail = await run(page, url, 'afterFail');
  assert.equal(afterFail.writes.length, 1, 'one magnetic frame, never resent');
  assert.match(afterFail.writes[0], /^0831/);
  assert.match(afterFail.note, /was not confirmed/);
  // DEV_INFO: the read on open, the write's firmware gate, then one automatic read after it.
  assert.equal(afterFail.versionReads, 3, 'one automatic read after the unconfirmed write');
  assert.equal(afterFail.editorBack, true, 'M3 is shown again after the automatic read');
  assert.deepEqual(afterFail.retry, { quiet: true, versionReads: 4, connect: false }, 'a failed automatic read raises no alert while its retry is pending, and the next read answers it');
  const saveThrows = await run(page, url, 'saveThrows');
  assert.equal(saveThrows.attempts, 1, 'the save was tried once and not again');
  assert.match(saveThrows.alertAfter, /Save M1 did not complete/, 'the alert outlives the automatic read');
  assert.ok(saveThrows.hold.includes('Auto-save waits after a problem.'), `the hold stays (${saveThrows.hold})`);
  assert.ok(saveThrows.versionReads >= 3, 'an automatic read followed the failed save');
  const saveUnconfirmed = await run(page, url, 'saveUnconfirmed');
  assert.equal(saveUnconfirmed.saveFrames, 1, 'one save frame, never resent');
  assert.match(saveUnconfirmed.alertAfter, /Save M1 was not confirmed/);
  assert.ok(saveUnconfirmed.hold.includes('Auto-save waits after a problem.'), `the hold stays (${saveUnconfirmed.hold})`);
  assert.ok(saveUnconfirmed.versionReads >= 3, 'an automatic read followed the unconfirmed save');
  const focus = await run(page, url, 'focus');
  assert.deepEqual(focus, { picked: true, afterFocus: [1, 2], afterVisible: [3, 'M2'], soon: 3, editing: [3, 4], press: 1, click: [1, '0811', true, 1], leftAgain: [0, 0, 0], joined: 1, typedDraft: [0, true, 1] },
    'a return to the window reads again, keeps an unapplied pick, shows outside changes, and is rate-limited');
  const focusSave = await run(page, url, 'focusSave');
  assert.deepEqual(focusSave, { reads: 1, saves: 1, count: 'All saved ▾' }, 'a return to the window during the quiet period reads, then the save goes out once');
  const focusSlow = await run(page, url, 'focusSlow');
  assert.deepEqual(focusSlow, { stillReading: true, fullReads: 1 }, 'a full read running when the window returns is that return\'s read');
  const early = await run(page, url, 'early');
  assert.deepEqual(early, { readsAtOpen: 0, whileHidden: 0, early: true, versionReads: 1 }, 'a return before any full read is not held back by the interval');
  const off = await run(page, url, 'off');
  assert.deepEqual(off, { onboarding: true, pagesRead: 0, versionReads: 0 }, '?autoread=0 shows the connect screen and reads nothing');
  return { open, replug, disconnect, retryJoined, disconnectWrite, unplugWrite, fps, bank, afterFail, saveThrows, saveUnconfirmed, focus, focusSave, focusSlow, early, off };
}

// The retry scenarios, in their own check (each check has its own time limit).
export async function verifyAutoReadRetry(page, url) {
  const retry = await run(page, url, 'retry');
  assert.deepEqual(retry, { retriedAfter: 3, pendingQuiet: [0, false], versionReads: 2, failedAgain: 2, gaveUp: [true, true], sticky: 0, writes: 0 },
    'a failed read is retried once by itself, about 3 s later, quietly; once its retry fails too the connect screen shows the failure, stays through a failing read and leaves after a successful one');
  const retryHidden = await run(page, url, 'retryHidden');
  assert.deepEqual(retryHidden, { whileHidden: [1, 0], rejected: 2, versionReads: 1, writes: 0 }, 'a retry due while hidden spends nothing; the failing read back in view arms a new one');
  const retryOverlap = await run(page, url, 'retryOverlap');
  assert.deepEqual(retryOverlap, { versionReads: 1, rejected: 1, writes: 0 }, 'a retry due during a running full read adds no read after it');
  const retryCoalesced = await run(page, url, 'retryCoalesced');
  assert.deepEqual(retryCoalesced, { writeSpannedRetry: true, failedFullReads: 2, writes: 1 }, 'a read queued behind the write stands for the deferred retry and keeps its mark (its failure arms no other)');
  const retryQueued = await run(page, url, 'retryQueued');
  assert.deepEqual(retryQueued, { writeSpannedRetry: true, failedFullReads: 2, writes: 1 }, 'a retry due during a write runs after it, still marked as the retry (its failure arms no other)');
  const retryBlur = await run(page, url, 'retryBlur');
  assert.deepEqual(retryBlur, { writeSpannedRetry: true, failedFullReads: 1, writes: 1 }, 'leaving the window suspends a deferred retry: nothing is read while away');
  const retryQuickReturn = await run(page, url, 'retryQuickReturn');
  assert.deepEqual(retryQuickReturn, { awayReads: 1, afterReturn: 2, later: 2, writes: 0 }, 'a quick return runs the suspended retry, once');
  const retryDoubleLeave = await run(page, url, 'retryDoubleLeave');
  assert.deepEqual(retryDoubleLeave, { awayReads: 1, afterReturn: 2, later: 2, writes: 0 }, 'a blur then a hidden tab keeps the suspended retry, and the return runs it once');
  const retryPresenceHidden = await run(page, url, 'retryPresenceHidden');
  assert.deepEqual(retryPresenceHidden, { versionReads: 0, rejected: 1, writes: 0 }, 'hidden during the retry\'s presence check: no read starts');
  return { retry, retryHidden, retryOverlap, retryCoalesced, retryQueued, retryBlur, retryQuickReturn, retryDoubleLeave, retryPresenceHidden };
}

async function run(page, url, scenario) {
  const origin = new URL(url).origin;
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  function installMock(origin, createFake, images, aux, scenario) {
    if (location.origin !== origin) return;
    const fake = createFake({
      pages: { 0x01: images.devInit, 0x19: images.magBank, 0x1a: images.magBank, 0x1b: images.magBank,
        0x06: images.mb, 0x11: images.lightCfg, 0x0f: images.g24, 0x0d: images.combo, 0x07: aux.mixTop, 0x08: aux.mixEnter },
    }, { rebootDisconnectMs: 30, rebootReconnectMs: 300,
      // focus: a slow Back Light write when the check asks for one (window.su68SlowLight).
      sendDelayMs: logical => logical[0] === 0x08 && logical[1] === 0x11 && window.su68SlowLight ? 1500 : 0, sendRejects(logical) {
      // retry: the next window.su68RejectReads sends fail (a keyboard held by another program).
      // retryQueued: full reads fail at their layer-1 page request (page 0x02), which a Back Light
      // write never reads.
      if (['retryQueued', 'retryCoalesced', 'retryJoined', 'retryBlur', 'retryQuickReturn', 'retryDoubleLeave'].includes(scenario) && window.su68RejectLayer1 && logical[0] === 0x08 && logical[1] === 0x00 && logical[2] === 0x02) {
        window.su68Layer1Rejected = (window.su68Layer1Rejected ?? 0) + 1;
        return true;
      }
      if (scenario.startsWith('retry') && window.su68RejectReads > 0) { window.su68RejectReads--; window.su68Rejected = (window.su68Rejected ?? 0) + 1; return true; }
      // saveThrows: Save M1 (08 c9) fails to send.
      if (scenario !== 'saveThrows' || logical[0] !== 0x08 || logical[1] !== 0xc9) return false;
      window.su68SaveAttempts = (window.su68SaveAttempts ?? 0) + 1;
      return true;
    }, onWrite(logical, f) {
      // afterFail: the magnetic write also changes an M1 byte, so it cannot be confirmed.
      if (scenario === 'afterFail' && logical[1] === 0x31) f.pages[0x19][0] ^= 1;
      // saveUnconfirmed: Save M1 lands, but the bank reads back changed.
      if (scenario === 'saveUnconfirmed' && logical[1] === 0xc9) f.pages[0x19][14 * 16 + 9] ^= 1;
      return undefined;
    } });
    Object.defineProperty(navigator, 'hid', { value: fake.hid });
    window.su68Fake = fake;
    // early: the keyboard is there when the page checks for it (Studio opens), and gone before
    // Studio's own presence check, so Studio starts without a full read.
    if (scenario === 'early') {
      const getDevices = fake.hid.getDevices.bind(fake.hid);
      let first = true;
      fake.hid.getDevices = async () => {
        const found = await getDevices();
        if (first) { first = false; fake.unplug(); }
        return found;
      };
    }
    // retry: the read on open fails once.
    if (scenario.startsWith('retry')) window.su68RejectReads = 1;
    if (scenario === 'focusSlow') {
      // A slow keyboard: the third report of the read on open is held 4 s.
      const send = fake.device.sendReport;
      let sends = 0;
      fake.device.sendReport = (...args) => {
        if (++sends === 1) window.su68FirstSend = performance.now();
        return (sends === 3 ? new Promise(resolve => setTimeout(resolve, 4000)) : Promise.resolve()).then(() => send.apply(fake.device, args));
      };
    }
    // Whether Read keyboard ever rendered (the fallback must not flash before the read on open).
    new MutationObserver(() => {
      if (!window.su68ReadSeen && [...document.querySelectorAll('button')].some(el => el.textContent.trim() === 'Read keyboard')) window.su68ReadSeen = true;
    }).observe(document, { childList: true, subtree: true });
  }

  await page.cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
  let script;
  try {
    script = await page.cdp('Page.addScriptToEvaluateOnNewDocument', {
      source: `(${installMock.toString()})(${JSON.stringify(origin)}, ${createFakeSu68.toString()}, ${JSON.stringify(bases)}, ${JSON.stringify(auxLighting)}, ${JSON.stringify(scenario)});`,
    });
    const target = new URL(url);
    target.searchParams.set('debug', '0');
    target.searchParams.set('autoread', scenario === 'off' ? '0' : '1');
    if (scenario.startsWith('save') || scenario === 'focusSave') target.searchParams.set('autosave', '1');
    await page.goto(target.href);
    assert.equal(new URL(await page.url()).origin, origin);
    return await page.evaluate(async scenario => {
      const fake = window.su68Fake;
      if (!fake) throw Error('Mock was not installed; stopping before UI interaction');
      const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
      const poll = async (label, read, tries = 400) => {
        for (let i = 0; i < tries; i++) {
          const found = read();
          if (found) return found;
          await wait(50);
        }
        throw Error(`Missing ${label}: ${document.querySelector('[role="alert"]')?.textContent ?? ''}`);
      };
      const button = label => [...document.querySelectorAll('button')].find(el => el.textContent.trim() === label);
      const status = label => [...document.querySelectorAll('.status-item')]
        .find(item => item.querySelector('.status-label')?.textContent.trim().toLowerCase() === label)?.querySelector('.status-value')?.textContent.trim();
      const idle = () => status('su68') !== 'Working…';
      if (scenario === 'off') {
        await poll('the connect screen', () => button('Request HID permission'));
        await wait(800);
        return { onboarding: true, pagesRead: fake.log.requests.length, versionReads: fake.log.versionReads };
      }
      if (scenario === 'focusSlow') {
        // 3.2 s after the read's first report: past the interval, the read still running.
        await poll('the first report', () => window.su68FirstSend !== undefined);
        await wait(window.su68FirstSend + 3200 - performance.now());
        const stillReading = !idle();
        window.dispatchEvent(new Event('focus'));
        await poll('the slow read on open', () => status('firmware') === '1.5.7' && idle());
        await wait(1000);
        return { stillReading, fullReads: fake.log.requests.join(',').split('2,4,19,').length - 1 };
      }
      if (scenario === 'retry') {
        // The read on open fails; one automatic retry 3 s later reads the keyboard.
        await poll('the failed read', () => window.su68Rejected === 1 && idle());
        const failedAt = performance.now();
        // While the retry is pending: no alert and no connect screen.
        await wait(300);
        const pendingQuiet = [document.querySelectorAll('[role="alert"]').length, document.querySelector('.onboarding') !== null];
        // Another HID device leaving does not cancel the retry.
        fake.hid.dispatchEvent(Object.assign(new Event('disconnect'), { device: { vendorId: 0x1234, productId: 1, productName: 'Other', collections: [] } }));
        await poll('the retry', () => status('firmware') === '1.5.7' && idle(), 200);
        const retriedAfter = Math.round((performance.now() - failedAt) / 1000);
        // A read that keeps failing is retried once, then left (a return or a replug reads again).
        await wait(3100);
        window.su68RejectReads = 1000;
        const before = window.su68Rejected;
        window.dispatchEvent(new Event('focus'));
        await wait(9000);
        const failedAgain = window.su68Rejected - before;
        // Both failed: the connect screen, with the failure on it.
        const gaveUp = [document.querySelector('.onboarding') !== null, document.querySelectorAll('.onboarding [role="alert"]').length > 0];
        // It stays while a later read runs and fails (no flicker back to the stale Studio), and leaves
        // once a read succeeds.
        let left = 0;
        const observer = new MutationObserver(() => { if (!document.querySelector('.onboarding')) left++; });
        observer.observe(document.body, { childList: true, subtree: true });
        window.dispatchEvent(new Event('blur'));
        window.dispatchEvent(new Event('focus'));
        await poll('the failing read', () => window.su68Rejected === before + failedAgain + 1 && idle());
        // (That read's failure arms its own retry, which fails too: wait past it and the focus interval.)
        await wait(3500);
        await poll('idle', () => idle());
        await wait(3200);
        const sticky = left;
        observer.disconnect();
        window.su68RejectReads = 0;
        window.dispatchEvent(new Event('blur'));
        window.dispatchEvent(new Event('focus'));
        await poll('the successful read', () => !document.querySelector('.onboarding'));
        return { retriedAfter, pendingQuiet, versionReads: fake.log.versionReads, failedAgain, gaveUp, sticky, writes: fake.log.writes.length };
      }
      if (scenario === 'retryHidden') {
        // Hidden when the retry is due: nothing runs and nothing is spent. Back in view, the read
        // that fails arms a new retry, which reads the keyboard.
        await poll('the failed read', () => window.su68Rejected === 1 && idle());
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
        await wait(4000);
        const whileHidden = [window.su68Rejected, fake.log.versionReads];
        window.su68RejectReads = 1;
        delete document.visibilityState;
        document.dispatchEvent(new Event('visibilitychange'));
        window.dispatchEvent(new Event('focus'));
        await poll('the read back in view', () => window.su68Rejected === 2 && idle());
        await poll('the new retry', () => status('firmware') === '1.5.7' && idle(), 200);
        return { whileHidden, rejected: window.su68Rejected, versionReads: fake.log.versionReads, writes: fake.log.writes.length };
      }
      if (scenario === 'retryOverlap') {
        // A full read already running when the retry is due: that read decides; no read after it.
        await poll('the failed read', () => window.su68Rejected === 1 && idle());
        await wait(2000);
        window.su68SlowLight = true;
        fake.hid.dispatchEvent(Object.assign(new Event('connect'), { device: fake.device }));
        await poll('the read', () => status('firmware') === '1.5.7' && idle(), 200);
        window.su68SlowLight = false;
        await wait(4000);
        return { versionReads: fake.log.versionReads, rejected: window.su68Rejected, writes: fake.log.writes.length };
      }
      if (scenario === 'retryQuickReturn' || scenario === 'retryDoubleLeave') {
        // A full read fails; the window is left at once and back within the focus interval (no read
        // of its own): the return runs the suspended retry, which fails, and no further one follows.
        await poll('the failed read', () => window.su68Rejected === 1 && idle());
        await poll('the retry', () => status('firmware') === '1.5.7' && idle(), 200);
        await wait(3100);
        window.su68RejectLayer1 = true;
        window.dispatchEvent(new Event('focus'));
        await poll('the second failed read', () => window.su68Layer1Rejected === 1 && idle());
        await wait(500);
        window.dispatchEvent(new Event('blur'));
        if (scenario === 'retryDoubleLeave') {
          Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
          document.dispatchEvent(new Event('visibilitychange'));
        }
        await wait(1000);
        const awayReads = window.su68Layer1Rejected;
        if (scenario === 'retryDoubleLeave') {
          delete document.visibilityState;
          document.dispatchEvent(new Event('visibilitychange'));
        }
        window.dispatchEvent(new Event('focus'));
        await wait(4000);
        const afterReturn = window.su68Layer1Rejected;
        await wait(4000);
        return { awayReads, afterReturn, later: window.su68Layer1Rejected, writes: fake.log.writes.length };
      }
      if (scenario === 'retryJoined') {
        await poll('the failed read', () => window.su68Rejected === 1 && idle());
        await poll('the retry', () => status('firmware') === '1.5.7' && idle(), 200);
        await wait(3100);
        window.su68RejectLayer1 = true;
        window.dispatchEvent(new Event('focus'));
        await poll('the second failed read', () => window.su68Layer1Rejected === 1 && idle());
        const failedAt = performance.now();
        // 2.7 s after the failure (the retry is due at 3 s), a connect event starts a presence check
        // that takes 800 ms: the retry joins it.
        await wait(2700);
        const getDevices = fake.hid.getDevices;
        let slowChecks = 0;
        fake.hid.getDevices = async () => { slowChecks++; await wait(800); return getDevices(); };
        fake.hid.dispatchEvent(Object.assign(new Event('connect'), { device: fake.device }));
        await wait(1200);
        fake.hid.getDevices = getDevices;
        const joined = slowChecks === 1 && performance.now() - failedAt > 3300;
        await poll('the joined read', () => window.su68Layer1Rejected === 2 && idle());
        await wait(5000);
        return { joined, failedFullReads: window.su68Layer1Rejected, writes: fake.log.writes.length };
      }
      if (scenario === 'retryQueued' || scenario === 'retryBlur' || scenario === 'retryCoalesced') {
        // The read on open fails and its retry reads the keyboard. Later full reads fail; a slow Back
        // Light write is running when the retry is due: the retry is deferred, runs when the write
        // ends, still marked as the retry, so its failure arms no other.
        await poll('the failed read', () => window.su68Rejected === 1 && idle());
        await poll('the retry', () => status('firmware') === '1.5.7' && idle(), 200);
        (await poll('Lighting', () => [...document.querySelectorAll('nav[aria-label="Sections"] button')].find(el => el.textContent.trim().endsWith('Lighting')))).click();
        await wait(3100);
        window.su68RejectLayer1 = true;
        window.dispatchEvent(new Event('focus'));
        await poll('the second failed read', () => window.su68Layer1Rejected === 1 && idle());
        const failedAt = performance.now();
        await wait(2000);
        window.su68SlowLight = true;
        (await poll('Back Light', () => document.querySelector('[role="switch"][aria-label="Back Light"]:not([disabled])'))).click();
        await poll('the slow write', () => fake.log.writes.length === 1);
        const startedAt = performance.now() - failedAt;
        // retryBlur: on to another window (the tab still visible) after the retry was deferred.
        if (scenario === 'retryBlur') { await wait(3200 - startedAt); window.dispatchEvent(new Event('blur')); }
        // retryCoalesced: a connect event while the write runs, after the retry was deferred.
        if (scenario === 'retryCoalesced') { await wait(3200 - startedAt); fake.hid.dispatchEvent(Object.assign(new Event('connect'), { device: fake.device })); }
        await poll('the end of the slow write', () => idle() && document.querySelector('[role="switch"][aria-label="Back Light"]:not([disabled])'), 400);
        const endedAt = performance.now() - failedAt;
        window.su68SlowLight = false;
        await wait(5000);
        return { writeSpannedRetry: startedAt < 2700 && endedAt > 3200, failedFullReads: window.su68Layer1Rejected, writes: fake.log.writes.length };
      }
      if (scenario === 'retryPresenceHidden') {
        // The tab is hidden while the retry's presence check is pending: no read starts.
        await poll('the failed read', () => window.su68Rejected === 1 && idle());
        const getDevices = fake.hid.getDevices;
        window.su68Pending = 0;
        fake.hid.getDevices = async () => { window.su68Pending++; await wait(1000); window.su68Pending--; return getDevices(); };
        await poll('the retry\'s presence check', () => window.su68Pending > 0, 200);
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
        await wait(2500);
        const result = { versionReads: fake.log.versionReads, rejected: window.su68Rejected, writes: fake.log.writes.length };
        delete document.visibilityState;
        fake.hid.getDevices = getDevices;
        return result;
      }
      if (scenario === 'early') {
        // Opened without the keyboard; it arrives while the tab is hidden (not read), and the window
        // returns within 3 s of opening: no full read has happened, so the interval does not apply.
        await poll('Studio', () => document.querySelector('nav[aria-label="Sections"]'));
        await wait(300);
        const readsAtOpen = fake.log.requests.length;
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
        fake.replug();
        await wait(200);
        const whileHidden = fake.log.requests.length - readsAtOpen;
        delete document.visibilityState;
        const returnedAt = performance.now();
        document.dispatchEvent(new Event('visibilitychange'));
        window.dispatchEvent(new Event('focus'));
        await poll('the read on return', () => status('firmware') === '1.5.7' && idle());
        return { readsAtOpen, whileHidden, early: returnedAt < 3000, versionReads: fake.log.versionReads };
      }
      await poll('the read on open', () => status('firmware') === '1.5.7' && idle());
      const onboarding = button('Request HID permission') !== undefined;
      if (scenario === 'open') {
        return { onboarding, firmware: status('firmware'), bank: status('bank'), versionReads: fake.log.versionReads, writes: [...fake.log.writes],
          readButtons: [!!button('Read keyboard'), document.querySelectorAll('.icon-button.refresh').length], flashed: !!window.su68ReadSeen };
      }
      const editorBank = () => document.querySelector('section[aria-label="Key editor"] h3')?.textContent ?? '';
      const bankTab = name => [...document.querySelectorAll('[role="tab"]')].find(el => !el.disabled && el.childNodes[0]?.textContent.trim() === name);
      if (scenario === 'bank') {
        const from = fake.log.requests.length;
        (await poll('M3 tab', () => bankTab('M3'))).click();
        const editor = await poll('M3 editor', () => editorBank().includes('M3')).then(() => true);
        await wait(300);
        const shown = { readButton: button('Read M3') !== undefined, editor, requests: fake.log.requests.length - from, writes: [...fake.log.writes] };
        // A write from that snapshot is verified, and its unsaved entry survives switching tabs.
        const cell = await poll('Space key', () => document.querySelector('button[aria-label="SPACE, row 4, column 5"]'));
        cell.click();
        await poll('Space key selected', () => cell.getAttribute('aria-pressed') === 'true');
        const field = await poll('Actuation point field', () => document.querySelector('input[type="number"][aria-label="Actuation point (mm)"]:not([disabled])'));
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, '0.950');
        field.dispatchEvent(new Event('input', { bubbles: true }));
        field.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
        const verified = await poll('the verified M3 write', () => [...document.querySelectorAll('[role="status"]')]
          .find(el => el.textContent.includes('verified against all three banks'))?.textContent);
        await poll('idle', () => idle());
        const unsaved = () => document.querySelector('section[aria-label="Unsaved changes"]')?.textContent ?? '';
        (await poll('M1 tab', () => bankTab('M1'))).click();
        await poll('M1 editor', () => editorBank().includes('M1'));
        (await poll('M3 tab', () => bankTab('M3'))).click();
        await poll('M3 editor again', () => editorBank().includes('M3'));
        const space = await poll('Space key', () => document.querySelector('button[aria-label="SPACE, row 4, column 5"]'));
        const value = space.querySelector('.key-value')?.textContent;
        const unsavedKept = unsaved().includes('M3: M3 row 4, column 5');
        (await poll('Save M3', () => [...document.querySelectorAll('button')].find(el => !el.disabled && el.textContent.trim() === 'Save M3'))).click();
        const saved = await poll('Save M3 confirmed', () => [...document.querySelectorAll('[role="status"]')]
          .find(el => el.textContent.includes('Save M3: saved to keyboard'))?.textContent);
        return { ...shown, verified: /M3 row 4, column 5/.test(verified), value, unsavedKept, saved: !!saved,
          frames: fake.log.writes.map(frame => frame.slice(0, 4)) };
      }
      if (scenario === 'focus') {
        const back = type => type === 'focus' ? window.dispatchEvent(new Event('focus')) : document.dispatchEvent(new Event('visibilitychange'));
        (await poll('Lighting', () => [...document.querySelectorAll('nav[aria-label="Sections"] button')].find(el => el.textContent.trim().endsWith('Lighting')))).click();
        const activeLabel = (await poll('the active Backlight tile', () => document.querySelector('[role="group"][aria-label="Backlight preset"] button.preset-card[aria-pressed="true"]'))).getAttribute('aria-label');
        const tile = await poll('an unpicked Backlight tile', () => document.querySelector('[role="group"][aria-label="Backlight preset"] button.preset-card[aria-pressed="false"]:not([disabled])'));
        const label = tile.getAttribute('aria-label');
        tile.click();
        const pressed = () => document.querySelector(`[role="group"][aria-label="Backlight preset"] button.preset-card[aria-label="${label}"]`)?.getAttribute('aria-pressed') === 'true';
        const picked = await poll('the pick', pressed);
        await wait(3100);
        // A preset picked and not applied: a return to the window waits (the pick holds only on its image).
        back('visibilitychange');
        back('focus');
        await wait(800);
        const draftWaits = fake.log.versionReads;
        // The active preset picked again (no draft): the waiting read follows. Focus and
        // visibilitychange together (as returning to a tab fires both) gave one read.
        (await poll('the active tile', () => document.querySelector(`[role="group"][aria-label="Backlight preset"] button.preset-card[aria-label="${activeLabel}"]`))).click();
        await poll('the read on focus', () => fake.log.versionReads === 2 && idle());
        await wait(200);
        const afterFocus = [draftWaits, fake.log.versionReads];
        // Changed on the keyboard meanwhile (as Fn + a bank key would): the active bank is M2.
        fake.pages[0x01][11] = 1;
        await wait(3100);
        back('visibilitychange');
        await poll('the read when shown', () => fake.log.versionReads === 3 && idle() && status('bank') === 'M2');
        const afterVisible = [fake.log.versionReads, status('bank')];
        back('focus');
        await wait(500);
        const soon = fake.log.versionReads;
        await wait(3100);
        const marker = document.createElement('div');
        marker.setAttribute('data-editing', '');
        document.body.append(marker);
        back('focus');
        await wait(800);
        const editing = [fake.log.versionReads];
        // The edit ends: the postponed read follows.
        marker.remove();
        await poll('the read after the edit', () => fake.log.versionReads === 4 && idle());
        editing.push(fake.log.versionReads);
        const fullReads = () => fake.log.requests.join(',').split('2,4,19,').length - 1;
        // A press right after the return (the click that brought the window back) postpones the read.
        await wait(3100);
        let reads = fullReads();
        back('focus');
        await wait(50);
        document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        await wait(2000);
        const press = fullReads() - reads;
        // A click that writes: the write goes first, then one full read.
        await wait(1200);
        reads = fullReads();
        back('focus');
        await wait(50);
        (await poll('Back Light', () => document.querySelector('[role="switch"][aria-label="Back Light"]:not([disabled])'))).click();
        await poll('the Back Light write', () => fake.log.writes.length === 1);
        const writeFirst = fullReads() === reads;
        await poll('the read after the write', () => fullReads() === reads + 1 && idle());
        await wait(800);
        const click = [fake.log.writes.length, fake.log.writes[0]?.slice(0, 4), writeFirst, fullReads() - reads];
        // Passing through: back, then hidden again within 50 ms: no read.
        await wait(3100);
        reads = fullReads();
        back('focus');
        await wait(50);
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
        document.dispatchEvent(new Event('visibilitychange'));
        await wait(1000);
        const leftAgain = [fullReads() - reads];
        delete document.visibilityState;
        // On to another window (alt-tab to MMPanel, the tab still visible): focus, then blur.
        back('focus');
        await wait(50);
        window.dispatchEvent(new Event('blur'));
        await wait(1000);
        leftAgain.push(fullReads() - reads);
        // A return during a slow write queues its read behind the write; leaving the window drops it.
        window.su68SlowLight = true;
        await wait(3100);
        reads = fullReads();
        (await poll('Back Light', () => document.querySelector('[role="switch"][aria-label="Back Light"]:not([disabled])'))).click();
        await poll('the slow write', () => fake.log.writes.length === 2);
        back('focus');
        await wait(600);
        window.dispatchEvent(new Event('blur'));
        await poll('the end of the slow write', () => idle() && document.querySelector('[role="switch"][aria-label="Back Light"]:not([disabled])'));
        await wait(1000);
        leftAgain.push(fullReads() - reads);
        window.su68SlowLight = false;
        // A connect during a return's presence check joins it: leaving the window then keeps the read.
        await wait(3100);
        reads = fullReads();
        const getDevices = fake.hid.getDevices;
        let slow = true;
        fake.hid.getDevices = async () => { if (slow) { slow = false; await wait(700); } return getDevices.call(fake.hid); };
        back('focus');
        await wait(450);
        fake.hid.dispatchEvent(Object.assign(new Event('connect'), { device: fake.device }));
        await wait(50);
        window.dispatchEvent(new Event('blur'));
        await poll('the joined read', () => fullReads() === reads + 1 && idle());
        await wait(800);
        fake.hid.getDevices = getDevices;
        const joined = fullReads() - reads;
        // A brightness typed and not applied: a return waits, and the typed value stays; putting the
        // shown value back lets the read follow.
        await wait(3100);
        reads = fullReads();
        const input = await poll('the brightness field', () => [...document.querySelectorAll('label.field')]
          .find(el => el.textContent.startsWith('Backlight brightness'))?.querySelector('input'));
        const type = text => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, text);
          input.dispatchEvent(new Event('input', { bubbles: true }));
        };
        const original = input.value;
        type(String((Number(original) + 7) % 256));
        const typed = input.value;
        back('focus');
        await wait(1000);
        const typedDraft = [fullReads() - reads, input.value === typed];
        type(original);
        await poll('the read after the draft', () => fullReads() === reads + 1 && idle());
        typedDraft.push(fullReads() - reads);
        return { picked, afterFocus, afterVisible, soon, editing, press, click, leftAgain, joined, typedDraft };
      }
      if (scenario === 'focusSave') {
        await wait(3100);
        // Only a full read reads the Programming pages 0x02, 0x04 and 0x13 (a magnetic write or save
        // reads DEV_INIT, 0x18 and the banks).
        const fullReads = () => fake.log.requests.join(',').split('2,4,19,').length - 1;
        const reads = fullReads();
        const cell = await poll('Space key', () => document.querySelector('button[aria-label="SPACE, row 4, column 5"]'));
        cell.click();
        await poll('Space key selected', () => cell.getAttribute('aria-pressed') === 'true');
        const field = await poll('Actuation point field', () => document.querySelector('input[type="number"][aria-label="Actuation point (mm)"]:not([disabled])'));
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, '0.950');
        field.dispatchEvent(new Event('input', { bubbles: true }));
        field.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
        await poll('the write', () => fake.log.writes.length === 1 && idle());
        window.dispatchEvent(new Event('focus'));
        await poll('the save', () => fake.log.writes.some(frame => frame.startsWith('08c9')) && idle());
        await wait(3000);
        return { reads: fullReads() - reads,
          saves: fake.log.writes.filter(frame => frame.startsWith('08c9')).length,
          count: document.querySelector('.unsaved-toggle')?.textContent };
      }
      if (scenario === 'saveThrows' || scenario === 'saveUnconfirmed') {
        const failure = scenario === 'saveThrows' ? 'did not complete' : 'was not confirmed';
        const cell = await poll('Space key', () => document.querySelector('button[aria-label="SPACE, row 4, column 5"]'));
        cell.click();
        await poll('Space key selected', () => cell.getAttribute('aria-pressed') === 'true');
        const field = await poll('Actuation point field', () => document.querySelector('input[type="number"][aria-label="Actuation point (mm)"]:not([disabled])'));
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, '0.950');
        field.dispatchEvent(new Event('input', { bubbles: true }));
        field.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
        await poll('the failed save', () => [...document.querySelectorAll('[role="alert"]')].some(el => el.textContent.includes(failure)));
        await poll('the automatic read', () => fake.log.versionReads >= 3 && idle());
        await wait(4500);
        return { attempts: window.su68SaveAttempts, saveFrames: fake.log.writes.filter(frame => frame.startsWith('08c9')).length, versionReads: fake.log.versionReads,
          alertAfter: [...document.querySelectorAll('[role="alert"]')].map(el => el.textContent).join(' | '),
          hold: [...document.querySelectorAll('.save-why')].map(el => el.textContent) };
      }
      if (scenario === 'afterFail') {
        (await poll('M3 tab', () => bankTab('M3'))).click();
        await poll('M3 editor', () => editorBank().includes('M3'));
        const cell = await poll('Space key', () => document.querySelector('button[aria-label="SPACE, row 4, column 5"]'));
        cell.click();
        await poll('Space key selected', () => cell.getAttribute('aria-pressed') === 'true');
        const field = await poll('Actuation point field', () => document.querySelector('input[type="number"][aria-label="Actuation point (mm)"]:not([disabled])'));
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, '0.950');
        field.dispatchEvent(new Event('input', { bubbles: true }));
        field.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
        const note = await poll('the unconfirmed note', () => [...document.querySelectorAll('[role="alert"]')].find(el => el.textContent.includes('was not confirmed'))?.textContent);
        await poll('the automatic read', () => fake.log.versionReads === 3 && idle());
        const editorBack = await poll('M3 shown again', () => editorBank().includes('M3')).then(() => true);
        await wait(500);
        const result = { note, writes: [...fake.log.writes], versionReads: fake.log.versionReads, editorBack };
        // An automatic read whose first frame fails to send (so DEV_INFO is not counted): no alert and no
        // connect screen while its retry is pending; the next automatic read (another connect) answers it.
        const emit = fake.device.sendReport;
        let failOnce = true;
        fake.device.sendReport = async (...args) => { if (failOnce) { failOnce = false; throw Error('simulated send failure'); } return emit.apply(fake.device, args); };
        fake.hid.dispatchEvent(Object.assign(new Event('connect'), { device: fake.device }));
        await poll('the failed read', () => !failOnce && idle());
        await wait(300);
        const quiet = ![...document.querySelectorAll('[role="alert"]')].some(el => el.textContent.includes('simulated send failure'))
          && !document.querySelector('.onboarding') && !button('Read again');
        fake.hid.dispatchEvent(Object.assign(new Event('connect'), { device: fake.device }));
        await poll('the next automatic read', () => fake.log.versionReads === 4 && idle());
        await wait(300);
        result.retry = { quiet, versionReads: fake.log.versionReads, connect: document.querySelector('.onboarding') !== null };
        return result;
      }
      if (scenario === 'fps') {
        const nav = async name => (await poll(`section ${name}`, () => [...document.querySelectorAll('nav[aria-label="Sections"] button')]
          .find(el => el.textContent.trim().endsWith(name)))).click();
        const click = async label => (await poll(label, () => [...document.querySelectorAll('button')]
          .find(el => !el.disabled && el.textContent.trim() === label))).click();
        const note = text => poll(text, () => [...document.querySelectorAll('[role="status"], [role="alert"]')]
          .find(el => el.textContent.includes(text))?.textContent);
        await nav('Device');
        await click('Turn FPS Enhance off');
        const from = fake.log.requests.length;
        await click('Reboot and apply');
        const note0 = await note('FPS Enhance 0: the keyboard saved DEV_INIT and rebooted');
        await poll('the read after the reboot', () => fake.log.requests.slice(from).includes(0x08) && idle());
        await wait(800);
        return { note: note0, writes: [...fake.log.writes], readAfter: fake.log.requests.slice(from) };
      }
      if (scenario === 'replug') {
        fake.unplug();
        // Nothing unsaved was lost: no alert, a status line; the keyboard is absent, so the connect
        // screen shows (it renders a moment after the firmware field clears: wait for both).
        await poll('the disconnect', () => status('firmware') === '—' && document.querySelector('.onboarding'));
        const unplugged = [document.querySelectorAll('[role="alert"]').length,
          [...document.querySelectorAll('[role="status"]')].some(el => el.textContent.includes('The keyboard disconnected. Studio reads it again when it returns.')),
          /Studio reads it when it appears/.test(document.querySelector('.onboarding')?.textContent ?? '')];
        // A connect event for a keyboard that is not there (stale) reads nothing and shows no alert.
        const requestsBefore = fake.log.requests.length;
        const alertBefore = document.querySelector('[role="alert"]')?.textContent ?? '';
        fake.hid.dispatchEvent(Object.assign(new Event('connect'), { device: fake.device }));
        await wait(500);
        const stale = [fake.log.requests.length - requestsBefore, fake.log.versionReads, (document.querySelector('[role="alert"]')?.textContent ?? '') === alertBefore];
        // The keyboard leaves between the presence check and the read (the check still lists it):
        // the read ends quietly and never asks for the chooser.
        const getDevices = fake.hid.getDevices;
        const requestDevice = fake.hid.requestDevice;
        let listed = false;
        let chooser = 0;
        fake.hid.getDevices = async () => (listed ? [] : (listed = true, [fake.device]));
        fake.hid.requestDevice = async options => { chooser++; return requestDevice(options); };
        fake.hid.dispatchEvent(Object.assign(new Event('connect'), { device: fake.device }));
        await wait(500);
        await poll('idle after the race', () => idle());
        const race = [chooser, fake.log.requests.length - requestsBefore, (document.querySelector('[role="alert"]')?.textContent ?? '') === alertBefore];
        fake.hid.getDevices = getDevices;
        fake.hid.requestDevice = requestDevice;
        // A presence check that finds nothing (a slow, stale one) while the keyboard arrives: the
        // connect during it runs one more check, which reads.
        let slowEmpty = true;
        fake.hid.getDevices = async () => {
          if (slowEmpty) { slowEmpty = false; await wait(300); return []; }
          return getDevices();
        };
        fake.hid.dispatchEvent(Object.assign(new Event('connect'), { device: fake.device }));
        await wait(50);
        fake.replug();
        // A second connect in the same tick (as two interfaces of one keyboard can announce): one read.
        fake.hid.dispatchEvent(Object.assign(new Event('connect'), { device: fake.device }));
        await wait(400);
        fake.hid.getDevices = getDevices;
        await poll('the read of the returning keyboard', () => fake.log.versionReads === 2 && status('firmware') === '1.5.7' && idle());
        await wait(500);
        const versionReads = fake.log.versionReads;
        // A hidden tab leaves a replugged keyboard alone (MMPanel may be using it); showing the tab reads it.
        await wait(3100);
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
        fake.unplug();
        fake.replug();
        await wait(800);
        const whileHidden = fake.log.versionReads - versionReads;
        delete document.visibilityState;
        document.dispatchEvent(new Event('visibilitychange'));
        await poll('the read when shown', () => fake.log.versionReads === versionReads + 1 && status('firmware') === '1.5.7' && idle());
        // The connect screen leaves a render after the read.
        for (let i = 0; i < 20 && document.querySelector('.onboarding'); i++) await wait(50);
        return { unplugged, stale, race, versionReads, writes: [...fake.log.writes], firmware: status('firmware'), hidden: [whileHidden, fake.log.versionReads - versionReads],
          back: [document.querySelector('.onboarding') === null, document.querySelectorAll('[role="status"]').length === 0 || ![...document.querySelectorAll('[role="status"]')].some(el => el.textContent.includes('The keyboard disconnected'))] };
      }
      if (scenario === 'unplugWrite') {
        // The keyboard leaves the bus while a write is being sent (nothing unsaved before it).
        (await poll('Lighting', () => [...document.querySelectorAll('nav[aria-label="Sections"] button')].find(el => el.textContent.trim().endsWith('Lighting')))).click();
        window.su68SlowLight = true;
        (await poll('Back Light', () => document.querySelector('[role="switch"][aria-label="Back Light"]:not([disabled])'))).click();
        await poll('the slow write', () => fake.log.writes.length === 1);
        fake.unplug();
        await poll('the connect screen', () => button('Request HID permission'));
        await wait(300);
        window.su68SlowLight = false;
        const alerts = [...document.querySelectorAll('.onboarding [role="alert"]')].filter(el => el.checkVisibility()).map(el => el.textContent);
        // The returning keyboard is read by itself; the alert stays.
        const reads = fake.log.versionReads;
        fake.replug();
        await poll('the read of the returning keyboard', () => fake.log.versionReads === reads + 1 && status('firmware') === '1.5.7' && idle());
        let after = [];
        for (let i = 0; i < 20; i++) {
          after = [...document.querySelectorAll('[role="alert"]')].map(el => el.textContent).filter(text => text.includes('outcome unknown (the keyboard disconnected'));
          if (after.length === 0) break;
          await wait(50);
        }
        return { alerts, after, reads: fake.log.versionReads - reads, writes: fake.log.writes.length };
      }
      if (scenario === 'disconnectWrite') {
        // The UI Disconnect while a write is being sent: the connect screen says its outcome is unknown.
        (await poll('Lighting', () => [...document.querySelectorAll('nav[aria-label="Sections"] button')].find(el => el.textContent.trim().endsWith('Lighting')))).click();
        window.su68SlowLight = true;
        (await poll('Back Light', () => document.querySelector('[role="switch"][aria-label="Back Light"]:not([disabled])'))).click();
        await poll('the slow write', () => fake.log.writes.length === 1);
        button('Disconnect').click();
        await poll('the connect screen', () => button('Request HID permission'));
        await wait(300);
        window.su68SlowLight = false;
        const alerts = [...document.querySelectorAll('.onboarding [role="alert"]')].filter(el => el.checkVisibility()).map(el => el.textContent);
        // Connecting reads the same keyboard again: that settles the alert (the unsaved list keeps the mark).
        const reads = fake.log.versionReads;
        button('Request HID permission').click();
        await poll('the read after connecting', () => fake.log.versionReads === reads + 1 && status('firmware') === '1.5.7' && idle());
        let after = [];
        for (let i = 0; i < 20; i++) {
          after = [...document.querySelectorAll('[role="alert"]')].map(el => el.textContent).filter(text => text.includes('outcome unknown (Disconnect'));
          if (after.length === 0) break;
          await wait(50);
        }
        return { alerts, after, writes: fake.log.writes.length };
      }
      // disconnect: the UI Disconnect returns to the connect screen; nothing is read until the user
      // connects again (the chooser), not even a replug or a return to the window.
      button('Disconnect').click();
      await poll('the connect screen', () => button('Request HID permission'));
      const screen = [!document.querySelector('nav[aria-label="Sections"]')?.checkVisibility(), button('Continue in test mode') !== undefined];
      const before = fake.log.requests.length;
      fake.unplug();
      fake.replug();
      window.dispatchEvent(new Event('focus'));
      await wait(800);
      const afterDisconnect = [fake.log.versionReads, fake.log.requests.length === before];
      button('Request HID permission').click();
      await poll('the read after connecting', () => fake.log.versionReads === 2 && status('firmware') === '1.5.7' && idle());
      const afterConnect = [fake.log.versionReads, status('firmware'), button('Disconnect') !== undefined];
      // Test mode from the connect screen leaves the keyboard alone.
      button('Disconnect').click();
      await poll('the connect screen again', () => button('Continue in test mode'));
      button('Continue in test mode').click();
      await poll('test mode', () => document.querySelector('nav[aria-label="Sections"]'));
      await wait(500);
      const testMode = [fake.log.versionReads, !button('Disconnect')];
      return { screen, afterDisconnect, afterConnect, testMode, writes: [...fake.log.writes] };
    }, scenario);
  } finally {
    if (script) await page.cdp('Page.removeScriptToEvaluateOnNewDocument', { identifier: script.identifier });
  }
}
