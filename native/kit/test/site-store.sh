#!/bin/bash
# Compile the updater's core (ios/Sources/KevinhgIphoneKit/SiteStore.swift) for this Mac and put it through its paces.
# Needs only Apple's command line tools, not Xcode.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
OUT="$(mktemp -d)"
swiftc -parse-as-library -o "$OUT/site-store" "$HERE/../ios/Sources/KevinhgIphoneKit/SiteStore.swift" "$HERE/site-store.swift"
"$OUT/site-store"
