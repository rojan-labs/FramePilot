#!/bin/sh
# Builds the native Vision helper (macOS only). The pack build copies the result to bin/ for the
# Fast engine; the desktop build stages it beside the engine, which asks it where subjects are.
#
# The target is the oldest macOS with the requests it makes: without one the binary only runs on
# the build machine's macOS or newer.
set -eu
cd "$(dirname "$0")"
mkdir -p build
xcrun swiftc -O -target "$(uname -m)-apple-macosx14.0" main.swift -o build/fp-vision-matte
