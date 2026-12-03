#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../../.."
: "${GRAPHITI_SIGN_IDENTITY:?Set GRAPHITI_SIGN_IDENTITY to a Developer ID Application signing identity}"
: "${GRAPHITI_NOTARY_PROFILE:?Set GRAPHITI_NOTARY_PROFILE to a notarytool Keychain profile}"
[[ "$GRAPHITI_SIGN_IDENTITY" == "Developer ID Application: "* ]] || { echo 'Developer ID Application identity required' >&2; exit 1; }
security find-identity -v -p codesigning | grep -F "\"$GRAPHITI_SIGN_IDENTITY\"" >/dev/null
xcrun notarytool history --keychain-profile "$GRAPHITI_NOTARY_PROFILE" --output-format json >/dev/null
export GRAPHITI_OFFICIAL_BUILD=1
export CSC_NAME="${GRAPHITI_SIGN_IDENTITY#Developer ID Application: }"
npm run pack:mac
dmg="release/Graphiti 共享记忆-$(node -p "require('./apps/desktop/package.json').version")-arm64.dmg"
codesign --force --timestamp --sign "$GRAPHITI_SIGN_IDENTITY" "$dmg"
result=$(xcrun notarytool submit "$dmg" --keychain-profile "$GRAPHITI_NOTARY_PROFILE" --wait --output-format json)
node -e 'const r=JSON.parse(process.argv[1]); if(r.status!=="Accepted")throw Error(r.status+" "+r.id)' "$result"
xcrun stapler staple "$dmg"
xcrun stapler validate "$dmg"
spctl -a -t open --context context:primary-signature -v "$dmg"
shasum -a 256 "$dmg" >"$dmg.sha256"
