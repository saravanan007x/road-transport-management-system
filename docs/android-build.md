# Web D3 Driver Android Build, Signing & Device Verification Guide

## 1. Verified Local Workstation Toolchain (Windows)

| Component | Verified Status / Version | Path |
|---|---|---|
| Node.js / npm | `v22.23.5` / `10.9.9` | System PATH |
| Java JDK 17 | `java 17.0.12 LTS` / `javac 17.0.12` | `C:\Program Files\Java\jdk-17` (`JAVA_HOME`) |
| Android SDK | `platforms/android-36`, `build-tools/35.0.0`, `36.0.0`, `36.1.0`, `cmdline-tools`, `ndk/27.1.12297006`, `emulator` | `C:\Users\PC\AppData\Local\Android\Sdk` (`ANDROID_HOME`) |
| `adb` (Platform Tools) | `1.0.41` (`36.0.0-13206524`) | `C:\Users\PC\AppData\Local\Android\Sdk\platform-tools\adb.exe` |

> **Important**: Java 27 (`C:\Program Files\Java\jdk-27`) is also present on this workstation but is **not** used for Android builds. `scripts/build-driver-apk.ps1` explicitly pins `JAVA_HOME=C:\Program Files\Java\jdk-17` for the build process without modifying system-wide OS settings.

---

## 2. Environment Templates & Backend Connectivity

Templates live in `apps/driver/`:
- `.env.example` (Development): `EXPO_PUBLIC_API_URL=http://10.0.2.2:3000/api`
- `.env.staging.example` (Staging): `EXPO_PUBLIC_API_URL=https://staging.transport.example.com/api`
- `.env.production.example` (Production): `EXPO_PUBLIC_API_URL=https://erp.transport.example.com/api`

### Connectivity Modes
1. **Android Emulator (Local Dev)**: Emulator automatically reaches host `localhost:3000` at `http://10.0.2.2:3000/api`.
2. **Physical Android Device over USB (`adb reverse`)**:
   ```powershell
   adb devices -l
   adb reverse tcp:3000 tcp:3000
   # Set EXPO_PUBLIC_API_URL=http://127.0.0.1:3000/api
   ```
3. **Staging / Production**: Strictly **HTTPS** with valid CA certificates. `app.config.ts` sets `usesCleartextTraffic: false` for staging and production builds, and `resolveMobileConfig()` throws at startup if a non-HTTPS URL is configured in staging/production.

---

## 3. Reproducible Local Android APK Build Commands

### Development Debug APK
```powershell
.\scripts\build-driver-apk.ps1 `
  -AppEnv development `
  -ApiUrl "http://10.0.2.2:3000/api" `
  -GradleTask assembleDebug
```
Output APK path: `apps\driver\android\app\build\outputs\apk\debug\app-debug.apk`

### Staging Release APK (Requires Release Keystore — Never Commit Keystores!)
1. Generate a private release keystore outside the repository (e.g., `D:\Secrets\webd3-driver-release.keystore`):
   ```powershell
   & "C:\Program Files\Java\jdk-17\bin\keytool.exe" -genkeypair -v -storetype PKCS12 `
     -keystore D:\Secrets\webd3-driver-release.keystore -alias webd3-driver `
     -keyalg RSA -keysize 2048 -validity 10000
   ```
2. Provide signing credentials via Gradle properties or environment variables (never committed to Git; `*.keystore`, `*.jks`, and `*.apk` are gitignored).
3. Run:
   ```powershell
   .\scripts\build-driver-apk.ps1 `
     -AppEnv staging `
     -ApiUrl "https://staging.transport.example.com/api" `
     -GradleTask assembleRelease `
     -CleanPrebuild
   ```

---

## 4. Installing & Testing on an Attached Android Device or Emulator

```powershell
# 1. Confirm device or running emulator is visible
adb devices -l

# 2. Forward local backend port (for USB development testing)
adb reverse tcp:3000 tcp:3000

# 3. Install the generated APK
adb install -r apps\driver\android\app\build\outputs\apk\debug\app-debug.apk

# 4. Launch Web D3 Driver
adb shell monkey -p com.webd3solutions.transport.driver.dev -c android.intent.category.LAUNCHER 1
```

> **Physical Device Verification Status**: `adb devices -l` reported zero connected physical devices during automated Phase 7 execution. Real-device camera, foreground/background GPS endurance under OEM battery policies, biometric prompt, and physical network-loss sync verification must be executed on a physical Android handset prior to production rollout.
