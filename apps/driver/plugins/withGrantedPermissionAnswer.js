const { withMainActivity } = require('expo/config-plugins');

// React Native 0.76 passes a permission answer on when the screen resumes. Android 16 answers a request for permissions
// that are already granted without leaving the screen, so nothing resumes and the caller waits for ever: the camera
// opened only once, and location sharing could not be started again. Answer those requests directly.
const OVERRIDE = `
  override fun requestPermissions(permissions: Array<String>, requestCode: Int, listener: com.facebook.react.modules.core.PermissionListener?) {
    val granted = android.content.pm.PackageManager.PERMISSION_GRANTED
    if (listener != null && permissions.all { checkSelfPermission(it) == granted }) {
      listener.onRequestPermissionsResult(requestCode, permissions, IntArray(permissions.size) { granted })
    } else {
      super.requestPermissions(permissions, requestCode, listener)
    }
  }
`;

module.exports = config => withMainActivity(config, mod => {
  const source = mod.modResults.contents;
  if (source.includes('override fun requestPermissions(')) return mod;
  const start = /class MainActivity : ReactActivity\(\) \{\r?\n/;
  if (!start.test(source)) throw new Error('MainActivity has changed: review withGrantedPermissionAnswer');
  mod.modResults.contents = source.replace(start, match => match + OVERRIDE);
  return mod;
});
