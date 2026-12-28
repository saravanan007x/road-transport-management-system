const fs = require('node:fs');
const path = require('node:path');
const { withDangerousMod } = require('expo/config-plugins');

// When a phone kills the app during a trip, Android wakes it again for the next position, but expo-location refuses to
// start its visible service unless the app is on screen. Without that service the app is killed again and again, and on
// a Xiaomi phone positions went missing for over an hour. So try it from the background too. Android allows that when
// the driver has exempted the app from battery optimisation; its refusal must not crash the app. A location service
// started in the background also needs "allow all the time", otherwise Android 14 and later end the app.
const EDITS = [
  [
    '    if (!AppForegroundedSingleton.isForegrounded) {\n',
    '    val allowedInBackground = context.checkSelfPermission(android.Manifest.permission.ACCESS_BACKGROUND_LOCATION) ==\n' +
    '      android.content.pm.PackageManager.PERMISSION_GRANTED\n' +
    '    if (!AppForegroundedSingleton.isForegrounded && !allowedInBackground) {\n'
  ],
  [
    '      context.startForegroundService(serviceIntent)\n',
    '      try {\n' +
    '        context.startForegroundService(serviceIntent)\n' +
    '      } catch (e: IllegalStateException) {\n' +
    '        Log.w(TAG, "Android refused to start the location service", e)\n' +
    '        return\n' +
    '      }\n'
  ],
  // Options read back after a restart hold JSON nulls, which the library cannot turn into a bundle: the app would crash
  [
    '      val serviceOptions = options.getArguments(FOREGROUND_SERVICE_KEY).toBundle()\n',
    '      val savedOptions = task.options[FOREGROUND_SERVICE_KEY] as Map<*, *>\n' +
    '      val serviceOptions = Bundle()\n' +
    '      for ((key, value) in savedOptions) {\n' +
    '        when (value) {\n' +
    '          is String -> serviceOptions.putString(key as String, value)\n' +
    '          is Boolean -> serviceOptions.putBoolean(key as String, value)\n' +
    '        }\n' +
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
