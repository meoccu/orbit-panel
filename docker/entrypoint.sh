#!/bin/sh
set -e
mkdir -p "$ORBIT_HOME/bin"
if [ ! -x "$ORBIT_HOME/bin/sing-box" ] && [ -x /opt/orbit-core/sing-box ]; then
  cp /opt/orbit-core/sing-box "$ORBIT_HOME/bin/sing-box"
  chmod +x "$ORBIT_HOME/bin/sing-box"
fi
exec node /app/bin/orbit.mjs start
