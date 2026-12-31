# Android Device Test Report — Phase 9.3

Tested 28 and 31 December 2026 against the isolated staging stack with fictional trips, customers and drivers. Results from a real phone and from an emulator are kept apart: an emulator shows how the app behaves, not how well GPS, the camera or the battery work.

## Devices

| | Real phone | Emulator |
|---|---|---|
| Model | Xiaomi 2201116PI | Android Studio Medium Phone |
| Android | 13, MIUI V816 | 16 |
| Connection | USB, `adb reverse` to staging | same |
| Who tapped | The device owner. MIUI did not allow input over USB, and this was not bypassed | Scripted |

Outages were real (cable unplugged) or simulated with [device-test-proxy.mjs](../scripts/device-test-proxy.mjs): connection refused, or the server completes the work and its answer is lost.

## Real phone

| Test | Result | Observed |
|---|---|---|
| Install over USB | PASS | The Phase 9.1 restriction is gone |
| Cold start | PASS | 0.44–1.05 s over 6 starts, no crash or ANR |
| Wrong sign-in | PASS | Refused without saying which part was wrong |
| Sign-in by mobile number | PASS | No password or token in the device log |
| Assigned trip and acceptance | PASS | Office notified; acceptance recorded once |
| Location, "all the time" | PASS | First position on the server within 1 s |
| Balanced accuracy | FAIL, fixed | 100 m. After asking for high accuracy: median 20 m, worst 83 m over 45 positions |
| Tracking after an app update | FAIL, fixed | Claimed background sharing while the location service was gone |
| Tracking notification | FAIL, fixed | Hidden on Android 13 because permission was never requested |
| 42 minutes unplugged, screen locked, walking (16:59–17:41) | PASS | Service ran throughout. Route about 910 m out and back. Longest gap 5 min 4 s while walking |
| Upload after that outage | PASS | All stored positions in one batch, none twice |
| App swiped away | PASS | Tracking and its notification continue |
| Notification swiped away | FAIL, fixed | Tracking continued unseen. The app now shows a notification again with the next position |
| About 3 hours unplugged in the evening (18:21–21:31), MIUI default settings | FAIL, fix under test | MIUI's cleaner killed the app at 19:35, then Android killed it 6 times for low memory. No positions for 73, 50 and 38 minutes, during which the phone moved about 3.2 km, 21 m and 2.1 km. The positions that were recorded all reached the server |
| Forced close with the first recovery fix | FAIL, fixed | The app crashed when Android restarted it: the location library could not read back its own options |
| Forced close with the corrected fix, Autostart on, battery "No restrictions" | PASS | Tracking and its notification came back by themselves after 30 s; positions reached the server |
| Second forced close within about a minute | Observed | Android shows "app has stopped" and does not restart tracking. It resumes when the app is opened |
| MIUI cleaner ("X" in recent apps) during tracking, Autostart on, battery "No restrictions" (31 Dec) | PASS | The app was not killed; tracking kept recording. The notification stayed until it was swiped away, which Android allows |
| Delivery with signature and camera POD photo (31 Dec) | PASS | 20 packages, signature and one photo reached the office; the photo passed the virus scan |
| Phone restart during tracking (31 Dec) | PASS, delayed | Tracking resumed by itself about 5 minutes after the restart, when MIUI delivered the start-up signal. It was not running at 3 minutes |
| Battery saver on, unplugged about 27 minutes (31 Dec) | PASS | Battery saver on as confirmed by the device owner. About one position per 150 m while moving, including with the screen off; all uploaded on reconnect |
| Expense with receipt photo, offline | PASS | ₹150 saved, survived closing the app, uploaded once with one clean-scanned photo and its original time |
| App killed offline and reopened | PASS | Signed in, trip readable from the saved copy, marked as saved; tracking restarted |
| "Last synced" while records waited | FAIL, fixed | Showed a time although nothing had been sent |
| Battery | Observed | Android attributes about 2.4 mAh to the app for the walk; the phone went from 63% to 56% |
| Memory | Observed | 84–123 MB (PSS) |

## Emulator (Android 16)

| Test | Result | Observed |
|---|---|---|
| Journey start with the answer lost | PASS | 1 event stored |
| Two deliveries, signature and POD photo offline, app killed, first sync answer lost | PASS | 2 deliveries, 1 photo, original times kept |
| Neither PTL customer sees the other | PASS | Checked after every stage |
| Camera refused, then allowed | PASS | Clear message; gallery still usable |
| Camera a second time | FAIL, fixed | Did nothing on Android 16 |
| Location refused; location switched off and on | PASS | Never shown as active; recovers by itself |
| Approximate changed to precise during a trip | FAIL, fixed | The running service kept approximate positions |
| Journey before dispatch | PASS | Refused with the reason |
| Loading confirmation, 19 of 20 and seal number | PASS | Recorded; office approval still required |
| Fuel 33.33 L × ₹94.57 | PASS | ₹3,152.02 |
| Three fast taps on an advance | PASS | 1 advance |
| Incident report | PASS | Office record created |
| Over-delivery, second delivery of a finished load | PASS | Refused |
| Refused, failed, damaged, partial delivery | PASS | Remaining packages correct |
| GIF, text renamed to JPG, 11 MB file | PASS | Refused |
| Driver verifies own POD, opens staff expenses | PASS | 403 |
| Office rejects a POD | PASS | Driver sees "Rejected" and the reason |
| Trip completed by the office | PASS | Service and notification end |
| Session revoked | PASS | Signed out; unsent records kept |
| Another driver signs in while records wait | PASS | Warned; cancel keeps them, and the first driver could send them |
| Account deactivated | PASS | Signed out at once, sign-in refused |
| Tamil, and text at 150% | FAIL, fixed | English headings, status labels cut off, tab labels under the gesture bar |

## Access limits (staging API)

A driver gets 404 for another driver's trip and cannot write to it; 403 for trips, customers, ledger, invoices, quotations, drivers, users, audit and the driver administration; 401 after signing out. The trip sent to the phone holds no freight, cost, margin or tax fields.

## Not executed

| Test | Needs |
|---|---|
| 60-minute and 2-hour continuous tracking; a measured driving run | The phone carried in a vehicle by a passenger |
| Restart, battery saver and the MIUI cleaner with default settings (Autostart off) | The device owner. All passing results used Autostart on and "No restrictions" |
| Permission withdrawn, precise/approximate choice, completion and deactivation on the real phone | The device owner. Passed on the emulator |
| Gallery and incident photo on the real phone | The device owner. Camera POD, signature and receipt photo were taken there |
| Fingerprint unlock | An enrolled finger |
| Password recovery by email; activation with an emailed token | A mail server on staging |
| Mobile data and Wi-Fi switching | An HTTPS staging address the phone can reach without USB |
| Readability in sunlight; Tamil wording | A person; a native speaker |
| Network and storage use over a full day | The long run |

## Limits to know

- An offline phone keeps recording after the office completes a trip, until it reconnects. The server then refuses those positions.
- A parked phone with the app closed uploads waiting records with its next recorded position, or when the app is opened.
- After a phone restart, tracking resumed after about 5 minutes on the test phone, or at once when the app is opened.
- The app has no alert for a newly assigned trip; the driver must open it.
- Activation tokens are long. The office should send them in a form the driver can copy.
