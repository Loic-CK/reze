#!/usr/bin/env bash
# Read existing CFamily summaries without enabling verbose scanner logging.
set -euo pipefail

project="${1:?Usage: sonar-cache-stats.sh PROJECT_ID}"
gcloud logging read \
    'resource.type="build" AND textPayload:"sonar-scan" AND
    (textPayload:"Analysis cache:" OR textPayload:"Incremental symbolic execution cache:")' \
    --project="$project" --freshness=7d --limit=40 \
    --format='value(resource.labels.build_id,textPayload)' |
    awk '/Analysis cache: [0-9]+\/[0-9]+ hits|Incremental symbolic execution cache: [0-9]+ hits/ {
        print
        found = 1
    }
    END {
        if (!found) {
            print "No CFamily cache summaries found in the last seven days." > "/dev/stderr"
            exit 1
        }
    }'
