#!/usr/bin/env bash
# Seats Steve headlessly with Magic Steve's bridge: the one jar .bridge-build/current names, built from the magic-steve
# branch of the mage-bench fork by scripts/build-bridge.py. Every table uses it (duels, pods, Steve vs. Steven).
set -e
. ./xmage-env.sh
DECK=$1
PORT=$2
OPPONENT=$3
DECK_TYPE=$4
GAME_TYPE=$5
TERMINAL_FILE=${6:-}
CP_FILE="$(pwd -W)/bridge-cp.txt"
BUILD_DIR="$(cd "$(dirname "$0")/.." && pwd -W)/.bridge-build"
if [ ! -r "$CP_FILE" ]; then
  echo "Build XMage and its cached classpath (bridge-cp.txt) before dealing."
  exit 1
fi
if ! IFS= read -r JAR_NAME < "$BUILD_DIR/current" ||
  [[ ! "$JAR_NAME" =~ ^mage-bench-bridge-[a-f0-9]{12}-[a-f0-9]{16}\.jar$ ]] ||
  [ ! -r "$BUILD_DIR/$JAR_NAME" ]; then
  echo "Build Magic Steve's bridge with python scripts/build-bridge.py."
  exit 1
fi
JAR="$BUILD_DIR/$JAR_NAME"
# A bridge being tried out (tools/pod-check.mjs --jar), so the one real games load stays as it is.
if [ -n "${MAGIC_BRIDGE_JAR:-}" ]; then JAR="$MAGIC_BRIDGE_JAR"; fi
CP="$JAR;$(cat "$CP_FILE")"
LOG_DIR="${MAGIC_BRIDGE_LOG_DIR:-$(pwd -W)}"
LOG="$LOG_DIR/steve-bridge-game-$PORT.log"
USERNAME="${MAGIC_BRIDGE_USERNAME:-Steve}"
# "bridge" hosts a table for several bridges (MAGIC_BRIDGE_PLAYER_SEATS, 2 unless told); a table id joins one (both empty
# for a CPU match).
OPPONENT_TYPE="${MAGIC_BRIDGE_OPPONENT_TYPE:-cpu}"
TABLE_ID="${MAGIC_BRIDGE_TABLE_ID:-}"
TABLE_ARGS=()
if [ -n "$TABLE_ID" ]; then TABLE_ARGS=("-Dxmage.bridge.tableId=$TABLE_ID"); fi
cd "${MAGIC_BRIDGE_LOG_DIR:-$MB/Mage.Client.Bridge}"
printf 'Magic Steve bridge: %s\n' "$JAR"
exec java $JVM_OPENS -Xmx1024m \
  -Dxmage.bridge.server=localhost -Dxmage.bridge.port=17171 "-Dxmage.bridge.mcpPort=$PORT" \
  "-Dxmage.bridge.username=$USERNAME" "-Dxmage.bridge.deck=$DECK" \
  "-Dxmage.bridge.opponentDeck=$OPPONENT" "-Dxmage.bridge.opponentName=${MAGIC_BRIDGE_OPPONENT_NAME:-Mage}" \
  "-Dxmage.bridge.podDecks=${MAGIC_BRIDGE_POD_DECKS:-}" "-Dxmage.bridge.podNames=${MAGIC_BRIDGE_POD_NAMES:-}" \
  "-Dxmage.bridge.playerSeats=${MAGIC_BRIDGE_PLAYER_SEATS:-2}" \
  "-Dxmage.bridge.gameType=$GAME_TYPE" "-Dxmage.bridge.deckType=$DECK_TYPE" \
  "-Dxmage.bridge.terminalFile=$TERMINAL_FILE" \
  "-Dxmage.bridge.opponentType=$OPPONENT_TYPE" "${TABLE_ARGS[@]}" \
  "-Dxmage.bridge.bridgelog=$LOG" -cp "$CP" mage.client.bridge.BridgeClient
