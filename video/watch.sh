#!/bin/bash
# Copy frames out of Aside REPL session folders while the REPL is still running.
while true; do
  for d in $HOME/.aside/u/0/sessions/*/artifacts/frames; do
    [ -d "$d" ] && rsync -a --ignore-existing "$d/" "$(dirname "$0")/frames/" 2>/dev/null
  done
  sleep 0.3
done
