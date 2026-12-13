#!/bin/sh
# Crash, bump and hazard-warning logic on a plain JVM with simulated drives.
set -e
cd "$(dirname "$0")/.."
if ! command -v javac >/dev/null 2>&1; then echo "javac not found: skipping the Android logic test"; exit 0; fi
OUT=$(mktemp -d)
SRC=android/app/src/main/java/org/sadaksaathi/app
javac -encoding UTF-8 -d "$OUT" $SRC/CrashDetector.java $SRC/BumpDetector.java $SRC/HazardWarner.java $SRC/PotholeDetector.java android/test/LogicTest.java 2>&1 | grep -v "^Picked up" || true
java -cp "$OUT" LogicTest 2>&1 | grep -v "^Picked up"
