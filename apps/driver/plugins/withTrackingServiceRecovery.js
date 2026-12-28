const fs = require('node:fs');
const path = require('node:path');
const { withDangerousMod } = require('expo/config-plugins');

// When a phone kills the app during a trip, Android wakes it again for the next position, but expo-location refuses to
// start its visible service unless the app is on screen. Without that service the app is killed again and again, and on
// a Xiaomi phone positions went missing for over an hour. Android does allow the start from the background when the
// driver has exempted the app from battery optimisation, so try it then. Android's refusal must not crash the app.
const EDITS = [
  [
    '    if (!AppForegroundedSingleton.isForegrounded) {\n',
    '    val exempt = (context.getSystemService(Context.POWER_SERVICE) as? android.os.PowerManager)\n' +
    '      ?.isIgnoringBatteryOptimizations(context.packageName) == true\n' +
    '    if (!AppForegroundedSingleton.isForegrounded && !exempt) {\n'
  ],
  [
    '      context.startForegroundService(serviceIntent)\n',
    '      try {\n' +
    '        context.startForegroundService(serviceIntent)\n' +
    '      } catch (e: IllegalStateException) {\n' +
    '        Log.w(TAG, "Android refused to start the location service", e)\n' +
    '        return\n' +
    '      }\n'
  ]
];

module.exports = config => withDangerousMod(config, ['android', mod => {
  const root = path.dirname(require.resolve('expo-location/package.json', { paths: [mod.modRequest.projectRoot] }));
  const file = path.join(root, 'android/src/main/java/expo/modules/location/taskConsumers/LocationTaskConsumer.kt');
  let source = fs.readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
  for (const [before, after] of EDITS) {
    if (source.includes(after)) continue;
    if (source.split(before).length !== 2) throw new Error('expo-location has changed: review withTrackingServiceRecovery');
    source = source.replace(before, () => after);
  }
  fs.writeFileSync(file, source);
  return mod;
}]);
