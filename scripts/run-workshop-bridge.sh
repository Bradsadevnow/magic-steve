#!/usr/bin/env bash
# Headless Commander loads Magic Steve's patched classes before the installed bridge.
set -e
. ./xmage-env.sh
DECK=$1
PORT=$2
OPPONENT=$3
DECK_TYPE=$4
GAME_TYPE=$5
TERMINAL_FILE=${6:-}
CP_FILE="$(pwd -W)/bridge-cp.txt"
BRIDGE_CLASSES="$(pwd -W)/mage-bench/Mage.Client.Bridge/target/classes"
OVERLAY_DIR="$(cd "$(dirname "$0")/.." && pwd -W)/.bridge-build"
if [ ! -r "$CP_FILE" ] || [ ! -d "$BRIDGE_CLASSES" ]; then
  echo "Build the XMage bridge and its cached classpath before dealing Commander."
  exit 1
fi
if ! IFS= read -r OVERLAY_NAME < "$OVERLAY_DIR/current" ||
  [[ ! "$OVERLAY_NAME" =~ ^mage-steve-bridge-[a-f0-9]{16}\.jar$ ]] ||
  [ ! -r "$OVERLAY_DIR/$OVERLAY_NAME" ]; then
  echo "Build the patched Commander bridge with python scripts/build-bridge-overlay.py."
  exit 1
fi
OVERLAY="$OVERLAY_DIR/$OVERLAY_NAME"
CP="$OVERLAY;$BRIDGE_CLASSES;$(cat "$CP_FILE")"
LOG_DIR="${MAGIC_BRIDGE_LOG_DIR:-$(pwd -W)}"
LOG="$LOG_DIR/steve-bridge-game-$PORT.log"
USERNAME="${MAGIC_BRIDGE_USERNAME:-Steve}"
# Steve vs. Steven: "bridge" hosts a table with two human seats; a table id joins one (both empty for a CPU match).
OPPONENT_TYPE="${MAGIC_BRIDGE_OPPONENT_TYPE:-cpu}"
TABLE_ID="${MAGIC_BRIDGE_TABLE_ID:-}"
TABLE_ARGS=()
if [ -n "$TABLE_ID" ]; then TABLE_ARGS=("-Dxmage.bridge.tableId=$TABLE_ID"); fi
cd "${MAGIC_BRIDGE_LOG_DIR:-$MB/Mage.Client.Bridge}"
printf 'Commander bridge overlay: %s\n' "$OVERLAY"
exec java $JVM_OPENS -Xmx1024m \
  -Dxmage.bridge.server=localhost -Dxmage.bridge.port=17171 "-Dxmage.bridge.mcpPort=$PORT" \
  "-Dxmage.bridge.username=$USERNAME" "-Dxmage.bridge.deck=$DECK" \
  "-Dxmage.bridge.opponentDeck=$OPPONENT" "-Dxmage.bridge.opponentName=${MAGIC_BRIDGE_OPPONENT_NAME:-Mage}" \
  "-Dxmage.bridge.podDecks=${MAGIC_BRIDGE_POD_DECKS:-}" "-Dxmage.bridge.podNames=${MAGIC_BRIDGE_POD_NAMES:-}" \
  "-Dxmage.bridge.gameType=$GAME_TYPE" "-Dxmage.bridge.deckType=$DECK_TYPE" \
  "-Dxmage.bridge.terminalFile=$TERMINAL_FILE" \
  "-Dxmage.bridge.opponentType=$OPPONENT_TYPE" "${TABLE_ARGS[@]}" \
  "-Dxmage.bridge.bridgelog=$LOG" -cp "$CP" mage.client.bridge.BridgeClient
