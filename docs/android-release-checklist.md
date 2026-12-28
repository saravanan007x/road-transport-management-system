# Android Release Checklist

Status 28 December 2026: **not ready to publish**. No private signing key exists yet.

## 1. Create the signing key (once, by the owner of the app)

Keep it outside the repository and OneDrive, with a backup in the company's password manager. Losing it can prevent updates. Do not send it by chat or email.

```powershell
& "C:\Program Files\Java\jdk-17\bin\keytool.exe" -genkeypair -v -keystore "$env:USERPROFILE\webd3-keys\driver-release.jks" -keyalg RSA -keysize 4096 -validity 10000 -alias webd3-driver
```

`keytool` asks for the password. Use Play App Signing, so that this is only the upload key.

## 2. Build

Set these for the current window only. The script passes them to Gradle without printing them, refuses a key inside the repository, and refuses a production build without a key.

```powershell
$env:WEBD3_KEYSTORE_FILE = "$env:USERPROFILE\webd3-keys\driver-release.jks"
```
```powershell
$env:WEBD3_KEY_ALIAS = 'webd3-driver'
```
```powershell
$env:WEBD3_KEYSTORE_PASSWORD = $env:WEBD3_KEY_PASSWORD = [Net.NetworkCredential]::new('', (Read-Host 'Key password' -AsSecureString)).Password
```
```powershell
.\scripts\build-driver-apk.ps1 -Profile production -ApiUrl https://YOUR-API/api -GradleTask bundleRelease -CleanPrebuild -VersionCode 2
```

## 3. Before every release

- [ ] CI and the manual Android workflow pass on the commit
- [ ] `VersionCode` is higher than the last upload; `version` in `apps/driver/app.config.ts` is right
- [ ] The output says `SIGNING=private key`, and the bundle contains the production address
- [ ] Not allowed in the manifest: `RECORD_AUDIO`, `SYSTEM_ALERT_WINDOW`, plain HTTP, `allowBackup`
- [ ] The Android tests marked "Not executed" in [android-device-test-report.md](android-device-test-report.md) are done on a real phone with this build
- [ ] The Play form for background location is complete, with a privacy policy and a video of the feature
- [ ] The Tamil text has been reviewed by a native speaker
- [ ] No keystore, password or `.env` file is in Git

## Identifiers

| Build | Package | HTTP |
|---|---|---|
| Development | `com.webd3solutions.transport.driver.dev` | Allowed, for USB testing |
| Staging | `com.webd3solutions.transport.driver.staging` | Refused |
| Production | `com.webd3solutions.transport.driver` | Refused |

Checked on the staging bundle of 28 December: version code from the parameter, only the HTTPS staging address, `allowBackup` off, plain HTTP off, no microphone or overlay permission.

Code shrinking (R8) is off. It can break native modules at run time, so switch it on only together with a full handset test.
