#!/bin/sh
# Compiles the native matcher on a plain JVM and checks it against the JavaScript parser.
set -e
cd "$(dirname "$0")/.."
if ! command -v javac >/dev/null 2>&1; then echo "javac not found: skipping the Android matcher test"; exit 0; fi
node scripts/gen-android-rules.js --check
OUT=$(mktemp -d)
node scripts/gen-android-fixtures.js "$OUT/golden.tsv" >/dev/null
javac -encoding UTF-8 -d "$OUT" android/app/src/main/java/org/sadaksaathi/app/TriggerMatcher.java android/test/GoldenTest.java 2>&1 | grep -v JAVA_TOOL_OPTIONS || true
java -Dfile.encoding=UTF-8 -cp "$OUT" GoldenTest android/app/src/main/assets/listen-rules.tsv "$OUT/golden.tsv" 2>&1 | grep -v JAVA_TOOL_OPTIONS
