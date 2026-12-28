import * as Notifications from 'expo-notifications';

export const TRACKING_NOTICE = {
  title: 'Web D3 Trip Tracking Active',
  body: 'Sharing location for your assigned active trip. Tap to open Web D3 Driver.'
};
const NOTICE_ID = 'trip-tracking';

/** False only when the phone could show the notice and does not. */
export async function isTrackingNoticeVisible(): Promise<boolean> {
  if (!(await Notifications.getPermissionsAsync()).granted) return true;
  return (await Notifications.getPresentedNotificationsAsync()).some(n => n.request.content.title === TRACKING_NOTICE.title);
}

/**
 * Since Android 13 the driver can swipe the location service's notification away while the service keeps running, and
 * could then believe that sharing has ended. The app cannot restore that one from the background, so it shows a
 * separate, silent one with the next recorded position.
 */
export async function restoreTrackingNotice(): Promise<void> {
  if (await isTrackingNoticeVisible()) return;
  await Notifications.setNotificationChannelAsync(NOTICE_ID, { name: 'Trip tracking', importance: Notifications.AndroidImportance.LOW });
  await Notifications.scheduleNotificationAsync({
    identifier: NOTICE_ID,
    content: { ...TRACKING_NOTICE, sticky: true, autoDismiss: false },
    trigger: { channelId: NOTICE_ID }
  });
}

export async function removeTrackingNotice(): Promise<void> {
  await Notifications.dismissNotificationAsync(NOTICE_ID).catch(() => {});
}
