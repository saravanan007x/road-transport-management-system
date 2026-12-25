# Physical Android Device Verification & Release Build Guide

## Current Verification Status
- **Local Debug APK**: Verified compiled at `apps/driver/android/app/build/outputs/apk/debug/app-debug.apk` (`153.9 MB`, JDK 17 + Gradle 8.10.2 + Android SDK 36).
- **Physical Handset Testing**: **BLOCKED** — `adb devices -l` returned `0` attached devices during Phase 9 verification. No physical-device camera, background GPS endurance, or OEM battery test is claimed as passed.

## 1. Connecting a Physical Android Device (No `10.0.2.2` Emulator Address!)
1. Enable **Developer Options → USB Debugging** on the Android handset and connect via USB.
2. Verify connection:
   ```powershell
   & "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe" devices -l
   ```
3. Forward the local Road API port (`3001`) over USB so the handset reaches `http://127.0.0.1:3001/api`:
   ```powershell
   & "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe" reverse tcp:3001 tcp:3001
   ```
4. Build and install the physical-device profile APK:
   ```powershell
   .\scripts\build-driver-apk.ps1 -Profile physical_device -GradleTask assembleDebug
   & "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe" install -r apps\driver\android\app\build\outputs\apk\debug\app-debug.apk
   ```

## 2. APK Size Analysis & Release Optimization
- Why debug APK is `153.9 MB`: Universal debug builds bundle all 4 native ABIs (`armeabi-v7a`, `arm64-v8a`, `x86`, `x86_64`), unstripped debug symbols, and unminified JS/Hermes assets.
- For Staging/Production distribution:
  1. Generate a private release keystore **outside Git** (`keytool -genkeypair -v -keystore webd3-driver-release.jks -keyalg RSA -keysize 2048 -validity 10000 -alias webd3-driver`).
  2. Enable R8/ProGuard shrinking (`android.enableProguardInReleaseBuilds=true`) and build an **Android App Bundle (`.aab`)** via `.\scripts\build-driver-apk.ps1 -Profile staging -GradleTask bundleRelease` (reduces per-device download size to ~25–35 MB via Google Play ABI splits without removing native modules).
  3. Never commit `.jks` files or keystore passwords to Git.

## 3. Physical Handset Acceptance Checklist (Execute on Real Device)
- [ ] Cold launch, sign in as `driver.muthu@vaigai-demo.test` (mobile number or email), switch language to Tamil (`தமிழ்`).
- [ ] Acknowledge assigned trip `TRP/MDU/2026-27/0002`, verify trip stops & cargo summary without freight price leakage.
- [ ] Grant camera permission, capture fuel receipt & POD photo, capture consignee digital signature, verify upload & ClamAV scan status.
- [ ] Grant foreground & background location permissions; verify visible persistent tracking indicator during active trip; verify tracking stops cleanly on trip completion/logout.
- [ ] Enable Airplane Mode → record fuel expense + delivery confirmation + GPS points → disable Airplane Mode → verify SQLite WAL offline queue syncs with zero duplicates.
- [ ] Test OEM battery optimization guidance (Xiaomi MIUI / Samsung One UI / Vivo / Oppo background restrictions) over a 30+ minute stationary + authorized travel run.
- [ ] Revoke driver session from Admin Dashboard → verify handset returns to login and clears local cached trip data on logout.
