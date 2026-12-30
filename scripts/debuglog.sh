#!/bin/sh
# Prints the extension's debug log from the browser's profile (storage.local leveldb).
#   scripts/debuglog.sh [brave|chrome] [lines]    default: brave 60
case "${1:-}" in
  chrome) B="Google/Chrome"; shift ;;
  brave) B="BraveSoftware/Brave-Browser"; shift ;;
  *) B="BraveSoftware/Brave-Browser" ;;
esac
D="$HOME/Library/Application Support/$B/Default/Local Extension Settings/pejdijmoenmkgeppbflobdenhhabjlaj"
[ -d "$D" ] || { echo "no storage yet"; exit 0; }
ls -t "$D"/*.log "$D"/*.ldb 2>/dev/null | while IFS= read -r f; do
  out=$(strings -n 4 "$f" | awk '/debugLog/{found=1; buf=""; next} found{buf=buf"\n"$0} END{print buf}')
  if [ -n "$out" ]; then printf '%b\n' "$out" | tail -n "${1:-60}"; exit 0; fi
done
