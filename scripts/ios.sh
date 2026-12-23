#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
python3 scripts/deps.py
cmake -S . -B build-ios -G "Unix Makefiles" \
    -DCMAKE_SYSTEM_NAME=iOS -DCMAKE_OSX_SYSROOT=iphoneos \
    -DCMAKE_OSX_DEPLOYMENT_TARGET=17.0 -DCMAKE_OSX_ARCHITECTURES=arm64 \
    -DCMAKE_TRY_COMPILE_TARGET_TYPE=STATIC_LIBRARY -DCMAKE_BUILD_TYPE=Release
cmake --build build-ios --target LocalForge --parallel 3
mkdir -p dist
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
mkdir -p "$stage/Payload"
app="$stage/Payload/LocalForge.app"
ditto build-ios/LocalForge.app "$app"
test -x "$app/LocalForge"
plutil -lint "$app/Info.plist"
xcrun lipo "$app/LocalForge" -verify_arch arm64
if [[ -n "${SIGN_IDENTITY:-}" ]]; then
  : "${PROVISIONING_PROFILE:?Indica el perfil del identificador dev.localforge.chat}"
  : "${ENTITLEMENTS:?Indica los entitlements que coinciden con el perfil}"
  cp "$PROVISIONING_PROFILE" "$app/embedded.mobileprovision"
  codesign --force --sign "$SIGN_IDENTITY" --entitlements "$ENTITLEMENTS" "$app"
  codesign --verify --strict "$app"
else
  codesign --force --sign - --timestamp=none "$app"
  codesign --verify "$app"
fi
out="$PWD/dist/LocalForge.ipa"
rm -f "$out"
(cd "$stage" && /usr/bin/zip -qyr "$out" Payload)
unzip -tq "$out"
shasum -a 256 "$out"
