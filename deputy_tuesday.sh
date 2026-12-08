#!/usr/bin/env bash
# Tuesday 11:30 America/New_York: the whole week's shifts are published at once.
# Race for them for 15 minutes, re-listing every 3 seconds:
#   - Saturday/Sunday shifts: claim anything open, any start time
#   - Monday-Friday shifts:  only if the start falls in 08:xx, 09:xx, 15:xx, 16:xx ET
set -u
exec python3 /opt/data/scripts/deputy_autoclaim.py \
  --mode week \
  --start-hours 8,9,15,16 \
  --minutes 15 \
  --interval 3
