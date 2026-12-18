#!/usr/bin/env bash
set -euo pipefail

# One-time setup helper for ReZE CI on Google Cloud Build (Always Free tier).
#
# Configures:
#   1. Required GCP APIs (cloudbuild.googleapis.com, secretmanager.googleapis.com)
#   2. Secret Manager secret for the GitLab Project Access Token + IAM binding
#   3. Initial build & push of pre-baked CI images (ci-lint:bookworm, ci-native:bullseye)
#   4. 2nd-gen GitLab Cloud Build triggers:
#        - reze-ci-main     (^main$ -> cloudbuild.yaml)
#        - reze-ci-mr       (MR targeting ^main$ -> cloudbuild.yaml)
#        - reze-release-tag (^vX.Y.Z(-beta.N|-rc.N)?$ -> cloudbuild.release.yaml)
#        - reze-ci-images   (^main$ on ci-builder/fetch-sdk changes -> cloudbuild.ci-builder.yaml)
#        - reze-website-sync (^main$ on docs/RPG/SDK changes -> cloudbuild.website-sync.yaml, when enabled)
#        - reze-sonar-main   (^main$ on code/config/test/Sonar changes -> cloudbuild.sonar.yaml, when enabled)
#
# Prerequisite: Connect your GitLab.com repository once in Cloud Build (2nd gen):
#   Cloud Console -> Cloud Build -> Repositories (2nd gen) -> Link GitLab host & repo.
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

PROJECT_ID="${GCP_PROJECT_ID:-}"
REGION="${GCP_REGION:-us-central1}"
CONNECTION="${GCP_GITLAB_CONNECTION:-gitlab}"
REPO_NAME="${GCP_GITLAB_REPO:-reze}"
SECRET_NAME="${GCP_GITLAB_SECRET:-gitlab-ci-token}"
WEBSITE_HOOK_SECRET="${GCP_WEBSITE_HOOK_SECRET:-cf-website-deploy-hook}"
SONAR_SECRET="${GCP_SONAR_SECRET:-sonar-token}"
SONAR_ORG="${SONAR_ORG:-}"
SONAR_PROJECT_KEY="${SONAR_PROJECT_KEY:-}"
SERVICE_ACCOUNT="${GCP_BUILD_SERVICE_ACCOUNT:-}"
GITLAB_TOKEN_FILE=""
WEBSITE_HOOK_FILE=""
SONAR_TOKEN_FILE=""
ENABLE_WEBSITE_SYNC=0
ENABLE_SONAR=0
SKIP_IMAGE_BUILD=0
SKIP_TRIGGERS=0
DRY_RUN=0

usage() {
    cat <<'EOF'
Usage: scripts/gcp-ci-setup.sh --project PROJECT_ID [OPTIONS]

Bootstrap ReZE CI on Google Cloud Build (Always Free e2-standard-2 pool).

Required:
  --project ID                GCP project ID (or set GCP_PROJECT_ID)

Options:
  --region REGION             Cloud Build region (default: us-central1)
  --connection NAME           2nd-gen GitLab connection name (default: gitlab)
  --repo NAME                 2nd-gen linked repository name (default: reze)
  --secret-name NAME          Secret Manager secret name (default: gitlab-ci-token)
  --gitlab-token-file PATH    Read GitLab Project Access Token from file (scopes: api, read_registry, write_registry)
  --website-hook-secret NAME  Secret Manager secret for Cloudflare Deploy Hook (default: cf-website-deploy-hook)
  --website-hook-file PATH    Read Cloudflare Workers Deploy Hook URL from file (enables reze-website-sync trigger)
  --enable-website-sync       Create/reconcile reze-website-sync trigger using existing --website-hook-secret
  --sonar-secret NAME         Secret Manager secret for SonarQube Cloud token (default: sonar-token)
  --sonar-token-file PATH     Read SonarQube Cloud token from file (enables reze-sonar-main trigger)
  --sonar-org ORG             SonarQube Cloud organization key (required with --enable-sonar)
  --sonar-project-key KEY     SonarQube Cloud project key (required with --enable-sonar)
  --enable-sonar              Create/reconcile reze-sonar-main trigger using existing --sonar-secret
  --service-account EMAIL     Optional dedicated Cloud Build service account email
  --skip-image-build          Skip building & pushing ci-lint/ci-native images now
  --skip-triggers             Skip creating Cloud Build triggers
  --dry-run                   Print gcloud commands without executing them
  -h, --help                  Show this help message
EOF
}

fail() {
    echo "[gcp-ci-setup] ERROR: $*" >&2
    exit 2
}

run_cmd() {
    if [[ "$DRY_RUN" -eq 1 ]]; then
        printf '  '
        printf '%q ' "$@"
        printf '\n'
    else
        "$@"
    fi
}

upsert_gitlab_trigger() {
    local trigger_name="$1"
    shift

    if [[ "$DRY_RUN" -eq 0 ]]; then
        local existing_json import_json
        existing_json="$(mktemp)"
        import_json="$(mktemp)"
        if gcloud builds triggers describe "$trigger_name" \
            --project="$PROJECT_ID" \
            --region="$REGION" \
            --format=json >"$existing_json" 2>/dev/null && [[ -s "$existing_json" ]]; then
            local description="" repository="" branch_pattern="" tag_pattern=""
            local pull_request_pattern="" comment_control=""
            local included_files="" build_config="" substitutions="" service_account=""
            local arg
            for arg in "$@"; do
                case "$arg" in
                    --description=*) description="${arg#--description=}" ;;
                    --repository=*) repository="${arg#--repository=}" ;;
                    --branch-pattern=*) branch_pattern="${arg#--branch-pattern=}" ;;
                    --tag-pattern=*) tag_pattern="${arg#--tag-pattern=}" ;;
                    --pull-request-pattern=*) pull_request_pattern="${arg#--pull-request-pattern=}" ;;
                    --comment-control=*) comment_control="${arg#--comment-control=}" ;;
                    --included-files=*) included_files="${arg#--included-files=}" ;;
                    --build-config=*) build_config="${arg#--build-config=}" ;;
                    --substitutions=*) substitutions="${arg#--substitutions=}" ;;
                    --service-account=*) service_account="${arg#--service-account=}" ;;
                esac
            done

            python3 - "$existing_json" "$import_json" "$trigger_name" "$description" "$repository" \
                "$branch_pattern" "$tag_pattern" "$pull_request_pattern" "$comment_control" \
                "$included_files" "$build_config" "$substitutions" "$service_account" <<'PY'
import json
import pathlib
import sys

(
    existing_path,
    import_path,
    trigger_name,
    description,
    repository,
    branch_pattern,
    tag_pattern,
    pull_request_pattern,
    comment_control,
    included_files,
    build_config,
    substitutions,
    service_account,
) = sys.argv[1:14]

data = json.loads(pathlib.Path(existing_path).read_text(encoding="utf-8"))
data.pop("createTime", None)
data.pop("resourceName", None)
data.pop("disabled", None)
data["name"] = trigger_name
data["description"] = description
data["filename"] = build_config

repo_event = data.get("repositoryEventConfig")
if not isinstance(repo_event, dict):
    repo_event = {}
repo_event["repository"] = repository
if pull_request_pattern:
    repo_event.pop("push", None)
    pr_cfg = {"branch": pull_request_pattern}
    if comment_control:
        pr_cfg["commentControl"] = comment_control
    repo_event["pullRequest"] = pr_cfg
else:
    repo_event.pop("pullRequest", None)
    if branch_pattern:
        repo_event["push"] = {"branch": branch_pattern}
    elif tag_pattern:
        repo_event["push"] = {"tag": tag_pattern}
data["repositoryEventConfig"] = repo_event

if included_files:
    data["includedFiles"] = [item for item in included_files.split(",") if item]
else:
    data.pop("includedFiles", None)

if substitutions:
    subs = data.get("substitutions")
    if not isinstance(subs, dict):
        subs = {}
    for pair in substitutions.split(","):
        if "=" in pair:
            key, val = pair.split("=", 1)
            subs[key] = val
    data["substitutions"] = subs

if service_account:
    data["serviceAccount"] = service_account

pathlib.Path(import_path).write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
PY
            gcloud builds triggers import \
                --source="$import_json" \
                --project="$PROJECT_ID" \
                --region="$REGION" \
                --quiet
            rm -f "$existing_json" "$import_json"
            return 0
        fi
        rm -f "$existing_json" "$import_json"
    fi

    run_cmd gcloud builds triggers create gitlab \
        --project="$PROJECT_ID" \
        --region="$REGION" \
        --name="$trigger_name" \
        "$@"
}

while [[ $# -gt 0 ]]; do
    case "$1" in
        --project)
            [[ $# -ge 2 ]] || fail "--project requires a value"
            PROJECT_ID="$2"
            shift 2
            ;;
        --region)
            [[ $# -ge 2 ]] || fail "--region requires a value"
            REGION="$2"
            shift 2
            ;;
        --connection)
            [[ $# -ge 2 ]] || fail "--connection requires a value"
            CONNECTION="$2"
            shift 2
            ;;
        --repo)
            [[ $# -ge 2 ]] || fail "--repo requires a value"
            REPO_NAME="$2"
            shift 2
            ;;
        --secret-name)
            [[ $# -ge 2 ]] || fail "--secret-name requires a value"
            SECRET_NAME="$2"
            shift 2
            ;;
        --gitlab-token-file)
            [[ $# -ge 2 ]] || fail "--gitlab-token-file requires a value"
            GITLAB_TOKEN_FILE="$2"
            shift 2
            ;;
        --website-hook-secret)
            [[ $# -ge 2 ]] || fail "--website-hook-secret requires a value"
            WEBSITE_HOOK_SECRET="$2"
            shift 2
            ;;
        --website-hook-file)
            [[ $# -ge 2 ]] || fail "--website-hook-file requires a value"
            WEBSITE_HOOK_FILE="$2"
            ENABLE_WEBSITE_SYNC=1
            shift 2
            ;;
        --enable-website-sync)
            ENABLE_WEBSITE_SYNC=1
            shift
            ;;
        --sonar-secret)
            [[ $# -ge 2 ]] || fail "--sonar-secret requires a value"
            SONAR_SECRET="$2"
            shift 2
            ;;
        --sonar-token-file)
            [[ $# -ge 2 ]] || fail "--sonar-token-file requires a value"
            SONAR_TOKEN_FILE="$2"
            ENABLE_SONAR=1
            shift 2
            ;;
        --sonar-org)
            [[ $# -ge 2 ]] || fail "--sonar-org requires a value"
            SONAR_ORG="$2"
            shift 2
            ;;
        --sonar-project-key)
            [[ $# -ge 2 ]] || fail "--sonar-project-key requires a value"
            SONAR_PROJECT_KEY="$2"
            shift 2
            ;;
        --enable-sonar)
            ENABLE_SONAR=1
            shift
            ;;
        --service-account)
            [[ $# -ge 2 ]] || fail "--service-account requires a value"
            SERVICE_ACCOUNT="$2"
            shift 2
            ;;
        --skip-image-build)
            SKIP_IMAGE_BUILD=1
            shift
            ;;
        --skip-triggers)
            SKIP_TRIGGERS=1
            shift
            ;;
        --dry-run)
            DRY_RUN=1
            shift
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        *)
            fail "Unknown option: $1"
            ;;
    esac
done

[[ -n "$PROJECT_ID" ]] || fail "--project PROJECT_ID is required"
if [[ "$DRY_RUN" -eq 0 ]]; then
    command -v gcloud >/dev/null 2>&1 || fail "gcloud CLI is required (https://cloud.google.com/sdk/docs/install)"
fi
if [[ -n "$GITLAB_TOKEN_FILE" && ! -r "$GITLAB_TOKEN_FILE" ]]; then
    fail "Cannot read --gitlab-token-file: $GITLAB_TOKEN_FILE"
fi
if [[ -n "$WEBSITE_HOOK_FILE" && ! -r "$WEBSITE_HOOK_FILE" ]]; then
    fail "Cannot read --website-hook-file: $WEBSITE_HOOK_FILE"
fi
if [[ -n "$SONAR_TOKEN_FILE" && ! -r "$SONAR_TOKEN_FILE" ]]; then
    fail "Cannot read --sonar-token-file: $SONAR_TOKEN_FILE"
fi
if [[ "$ENABLE_SONAR" -eq 1 ]]; then
    [[ -n "$SONAR_ORG" ]] || fail "--sonar-org is required when --enable-sonar or --sonar-token-file is set"
    [[ -n "$SONAR_PROJECT_KEY" ]] || fail "--sonar-project-key is required when --enable-sonar or --sonar-token-file is set"
fi

REPO_RESOURCE="projects/${PROJECT_ID}/locations/${REGION}/connections/${CONNECTION}/repositories/${REPO_NAME}"

echo "==> 1. Enabling Cloud Build and Secret Manager APIs on project ${PROJECT_ID}"
run_cmd gcloud services enable \
    cloudbuild.googleapis.com \
    secretmanager.googleapis.com \
    --project="$PROJECT_ID"

if [[ -z "$SERVICE_ACCOUNT" ]]; then
    if [[ "$DRY_RUN" -eq 1 ]]; then
        PROJECT_NUMBER="<PROJECT_NUMBER>"
    else
        PROJECT_NUMBER="$(gcloud projects describe "$PROJECT_ID" --format='value(projectNumber)')"
    fi
    # Newer GCP projects default Cloud Build triggers to the Compute Engine default SA;
    # grant access to both the legacy Cloud Build SA and Compute Engine default SA
    # unless a custom --service-account is explicitly supplied.
    IAM_MEMBERS=(
        "serviceAccount:${PROJECT_NUMBER}@cloudbuild.gserviceaccount.com"
        "serviceAccount:${PROJECT_NUMBER}-compute@developer.gserviceaccount.com"
    )
    TRIGGER_SA_ARGS=()
else
    IAM_MEMBERS=("serviceAccount:${SERVICE_ACCOUNT}")
    TRIGGER_SA_ARGS=("--service-account=projects/${PROJECT_ID}/serviceAccounts/${SERVICE_ACCOUNT}")
fi

echo "==> 2. Configuring Secret Manager secret '${SECRET_NAME}'"
if [[ "$DRY_RUN" -eq 1 ]]; then
    run_cmd gcloud secrets create "$SECRET_NAME" --replication-policy=automatic --project="$PROJECT_ID"
    if [[ -n "$GITLAB_TOKEN_FILE" ]]; then
        run_cmd gcloud secrets versions add "$SECRET_NAME" --data-file="$GITLAB_TOKEN_FILE" --project="$PROJECT_ID"
    fi
else
    if ! gcloud secrets describe "$SECRET_NAME" --project="$PROJECT_ID" >/dev/null 2>&1; then
        gcloud secrets create "$SECRET_NAME" --replication-policy=automatic --project="$PROJECT_ID"
    fi
    if [[ -n "$GITLAB_TOKEN_FILE" ]]; then
        gcloud secrets versions add "$SECRET_NAME" --data-file="$GITLAB_TOKEN_FILE" --project="$PROJECT_ID"
    else
        echo "[gcp-ci-setup] Note: --gitlab-token-file not supplied; ensure '${SECRET_NAME}' has an enabled secret version."
    fi
fi

for member in "${IAM_MEMBERS[@]}"; do
    run_cmd gcloud secrets add-iam-policy-binding "$SECRET_NAME" \
        --member="$member" \
        --role="roles/secretmanager.secretAccessor" \
        --project="$PROJECT_ID"
done

ensure_optional_secret() {
    local secret_name="$1" data_file="$2" flag_name="$3"
    if [[ "$DRY_RUN" -eq 1 ]]; then
        run_cmd gcloud secrets create "$secret_name" --replication-policy=automatic --project="$PROJECT_ID"
        if [[ -n "$data_file" ]]; then
            run_cmd gcloud secrets versions add "$secret_name" --data-file="$data_file" --project="$PROJECT_ID"
        fi
    else
        if ! gcloud secrets describe "$secret_name" --project="$PROJECT_ID" >/dev/null 2>&1; then
            gcloud secrets create "$secret_name" --replication-policy=automatic --project="$PROJECT_ID"
        fi
        if [[ -n "$data_file" ]]; then
            gcloud secrets versions add "$secret_name" --data-file="$data_file" --project="$PROJECT_ID"
        else
            echo "[gcp-ci-setup] Note: ${flag_name} not supplied; ensure '${secret_name}' has an enabled secret version."
        fi
    fi

    for member in "${IAM_MEMBERS[@]}"; do
        run_cmd gcloud secrets add-iam-policy-binding "$secret_name" \
            --member="$member" \
            --role="roles/secretmanager.secretAccessor" \
            --project="$PROJECT_ID"
    done
}

if [[ "$ENABLE_WEBSITE_SYNC" -eq 1 ]]; then
    echo "==> 2b. Configuring Secret Manager secret '${WEBSITE_HOOK_SECRET}' for website sync"
    ensure_optional_secret "$WEBSITE_HOOK_SECRET" "$WEBSITE_HOOK_FILE" "--website-hook-file"
fi

if [[ "$ENABLE_SONAR" -eq 1 ]]; then
    echo "==> 2c. Configuring Secret Manager secret '${SONAR_SECRET}' for SonarQube Cloud"
    ensure_optional_secret "$SONAR_SECRET" "$SONAR_TOKEN_FILE" "--sonar-token-file"
fi

if [[ "$SKIP_IMAGE_BUILD" -eq 0 ]]; then
    echo "==> 3. Building and pushing pre-baked CI images (ci-lint:bookworm, ci-native:bullseye)"
    run_cmd gcloud builds submit \
        --project="$PROJECT_ID" \
        --region="$REGION" \
        --config="cloudbuild.ci-builder.yaml" \
        --substitutions="_GITLAB_TOKEN_SECRET=${SECRET_NAME}" \
        .
fi

if [[ "$SKIP_TRIGGERS" -eq 0 ]]; then
    echo "==> 4. Creating or updating 2nd-gen GitLab Cloud Build triggers for ${REPO_RESOURCE}"
    upsert_gitlab_trigger "reze-ci-main" \
        --description="ReZE branch CI (hygiene, unit tests, i386 build, package smoke)" \
        --repository="$REPO_RESOURCE" \
        --branch-pattern="^main$" \
        --build-config="cloudbuild.yaml" \
        ${TRIGGER_SA_ARGS[@]+"${TRIGGER_SA_ARGS[@]}"}

    upsert_gitlab_trigger "reze-ci-mr" \
        --description="ReZE MR CI (hygiene, unit tests, i386 build, SDK tests, package smoke)" \
        --repository="$REPO_RESOURCE" \
        --pull-request-pattern="^main$" \
        --comment-control="COMMENTS_ENABLED_FOR_EXTERNAL_CONTRIBUTORS_ONLY" \
        --build-config="cloudbuild.yaml" \
        ${TRIGGER_SA_ARGS[@]+"${TRIGGER_SA_ARGS[@]}"}

    upsert_gitlab_trigger "reze-release-tag" \
        --description="ReZE release (Generic Packages, server image, GitLab Release)" \
        --repository="$REPO_RESOURCE" \
        --tag-pattern="^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-(beta|rc)\.(0|[1-9][0-9]*))?$" \
        --build-config="cloudbuild.release.yaml" \
        --substitutions="_GITLAB_TOKEN_SECRET=${SECRET_NAME}" \
        ${TRIGGER_SA_ARGS[@]+"${TRIGGER_SA_ARGS[@]}"}

    upsert_gitlab_trigger "reze-ci-images" \
        --description="Refresh pre-baked ci-lint & ci-native images when Dockerfile, fetch-sdk, or paths helper changes" \
        --repository="$REPO_RESOURCE" \
        --branch-pattern="^main$" \
        --included-files="scripts/docker/ci-builder.Dockerfile,scripts/fetch-sdk.sh,scripts/lib/paths.sh" \
        --build-config="cloudbuild.ci-builder.yaml" \
        --substitutions="_GITLAB_TOKEN_SECRET=${SECRET_NAME}" \
        ${TRIGGER_SA_ARGS[@]+"${TRIGGER_SA_ARGS[@]}"}

    if [[ "$ENABLE_WEBSITE_SYNC" -eq 1 ]]; then
        upsert_gitlab_trigger "reze-website-sync" \
            --description="Trigger reze-website Cloudflare Workers rebuild on docs, RPG config, or SDK type updates" \
            --repository="$REPO_RESOURCE" \
            --branch-pattern="^main$" \
            --included-files="README.md,docs/**,CHANGELOG.md,configs/reze/rpg.json,native/scripts/types/reze.d.ts" \
            --build-config="cloudbuild.website-sync.yaml" \
            --substitutions="_WEBSITE_DEPLOY_HOOK_SECRET=${WEBSITE_HOOK_SECRET}" \
            ${TRIGGER_SA_ARGS[@]+"${TRIGGER_SA_ARGS[@]}"}
    fi

    if [[ "$ENABLE_SONAR" -eq 1 ]]; then
        upsert_gitlab_trigger "reze-sonar-main" \
            --description="ReZE SonarQube Cloud analysis on main (secret-isolated)" \
            --repository="$REPO_RESOURCE" \
            --branch-pattern="^main$" \
            --included-files="native/**,scripts/**,configs/reze/**,tests/**,sonar-project.properties,cloudbuild.sonar.yaml" \
            --build-config="cloudbuild.sonar.yaml" \
            --substitutions="_SONAR_TOKEN_SECRET=${SONAR_SECRET},_SONAR_ORG=${SONAR_ORG},_SONAR_PROJECT_KEY=${SONAR_PROJECT_KEY}" \
            ${TRIGGER_SA_ARGS[@]+"${TRIGGER_SA_ARGS[@]}"}
    fi
fi

echo "[gcp-ci-setup] Done."
