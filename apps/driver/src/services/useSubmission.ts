import { useCallback, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { countPendingQueueItems } from '../offline/database';
import { DriverSubmission, submitOperation, SubmitResult } from '../offline/submit';
import { t } from '../i18n';
import { useDriverStore } from '../store/useDriverStore';

/** One submission at a time per screen, always ending in a message that says what happened to the record. */
export function useSubmission() {
  const { language, setSyncStatus } = useDriverStore();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const active = useRef(false);
  // An old result must not greet the driver when they come back to the screen
  useFocusEffect(useCallback(() => () => { setMsg(''); setErr(''); }, []));

  async function run<T>(work: () => Promise<T>): Promise<T | null> {
    if (active.current) return null; // a second tap before the button is redrawn
    active.current = true;
    setBusy(true);
    setErr('');
    setMsg('');
    try {
      return await work();
    } catch (e) {
      setErr(e instanceof Error ? e.message : t(language, 'actionFailed'));
      return null;
    } finally {
      active.current = false;
      setBusy(false);
      setSyncStatus(await countPendingQueueItems().catch(() => 0));
    }
  }

  const submit = (build: () => Promise<DriverSubmission> | DriverSubmission, sentMessage: (row: any) => string): Promise<SubmitResult | null> =>
    run(async () => {
      const result = await submitOperation(await build());
      setMsg(result.sent ? sentMessage(result.row) : t(language, 'offlineSavedNotice'));
      return result;
    });

  return { busy, msg, err, setMsg, setErr, run, submit };
}
