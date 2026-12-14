#!/usr/bin/env bash
# Headless Commander uses the same compiled bridge and classpath as the Table launcher.
set -e
. ./xmage-env.sh
DECK=$1
PORT=$2
OPPONENT=$3
DECK_TYPE=$4
GAME_TYPE=$5
CP_FILE="$(pwd -W)/bridge-cp.txt"
BRIDGE_CLASSES="$(pwd -W)/mage-bench/Mage.Client.Bridge/target/classes"
if [ ! -r "$CP_FILE" ] || [ ! -d "$BRIDGE_CLASSES" ]; then
  echo "Build the XMage bridge and its cached classpath before dealing Commander."
  exit 1
fi
CP="$BRIDGE_CLASSES;$(cat "$CP_FILE")"
LOG="$(pwd -W)/steve-bridge-game-$PORT.log"
cd "$MB/Mage.Client.Bridge"
exec java $JVM_OPENS -Xmx1024m \
  -Dxmage.bridge.server=localhost -Dxmage.bridge.port=17171 "-Dxmage.bridge.mcpPort=$PORT" \
  -Dxmage.bridge.username=Steve "-Dxmage.bridge.deck=$DECK" \
  "-Dxmage.bridge.opponentDeck=$OPPONENT" -Dxmage.bridge.opponentName=Mage \
  "-Dxmage.bridge.gameType=$GAME_TYPE" "-Dxmage.bridge.deckType=$DECK_TYPE" \
  "-Dxmage.bridge.bridgelog=$LOG" -cp "$CP" mage.client.bridge.BridgeClient
