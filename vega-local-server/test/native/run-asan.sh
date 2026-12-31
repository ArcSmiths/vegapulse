#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MOD_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
TMP_DIR="$(mktemp -d /tmp/vegapulse-localhttp-test.XXXXXX)"
cleanup() {
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

mkdir -p "$TMP_DIR/generated"
cp "$MOD_DIR/kepler/turbo-modules/LocalHttpServer.h" "$TMP_DIR/LocalHttpServer.h"
cp "$MOD_DIR/kepler/turbo-modules/LocalHttpServer.cpp" "$TMP_DIR/LocalHttpServer.cpp"
cp "$SCRIPT_DIR/stub/generated/LocalHttpServerSpec.h" "$TMP_DIR/generated/LocalHttpServerSpec.h"

CXX_BIN="${CXX:-c++}"
ASAN_FLAGS="${ASAN_OPTIONS:-}"
if [ "$(uname -s)" = "Linux" ]; then
  export ASAN_OPTIONS="${ASAN_FLAGS:+${ASAN_FLAGS}:}detect_leaks=1"
fi

run_suite() {
  local edition="$1"
  shift
  echo "Native suite: $edition edition"
  "$CXX_BIN" \
    -std=c++17 \
    -O1 \
    -g \
    -Wall \
    -Wextra \
    -fsanitize=address,undefined \
    -fno-sanitize-recover=undefined \
    -fno-omit-frame-pointer \
    -DVEGAPULSE_NATIVE_TEST \
    "-DVEGA_LOCAL_SERVER_STORAGE_DIR=\"$TMP_DIR/compiled-storage\"" \
    -pthread \
    "$@" \
    -I"$TMP_DIR" \
    "$TMP_DIR/LocalHttpServer.cpp" \
    "$SCRIPT_DIR/local_http_server_test.cpp" \
    -o "$TMP_DIR/local_http_server_test"

  "$TMP_DIR/local_http_server_test"
}

run_suite standard
run_suite Appstore -DVEGA_LOCAL_SERVER_APPSTORE_EDITION=1
