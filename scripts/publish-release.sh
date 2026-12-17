#!/usr/bin/env bash
# Make a draft release public, but only when it is complete: the updater file has to list the
# Mac and the Windows build of this version, and every file it points at has to be uploaded.
# Run by the `publish` job in .github/workflows/build-apps.yml after both builds succeeded.
#
#   publish-release.sh <tag> <release id>      (DRY_RUN=1: check only, change nothing)
#
# Needs gh (GH_TOKEN), jq and GITHUB_REPOSITORY (owner/name).
set -euo pipefail

TAG="${1:?tag}"
ID="${2:?release id}"
REPO="${GITHUB_REPOSITORY:?owner/name}"
PLATFORMS=(darwin-aarch64 windows-x86_64)

fail() {
  echo "✗ $1 The release stays hidden." >&2
  exit 1
}

release=$(gh api "repos/$REPO/releases/$ID")
[[ "$(jq -r .tag_name <<<"$release")" == "$TAG" ]] || fail "Release $ID doesn't belong to $TAG."

names=$(jq -r '.assets[] | select(.state == "uploaded") | .name' <<<"$release")
json_id=$(jq -r 'first(.assets[] | select(.name == "latest.json") | .id) // empty' <<<"$release")
[[ -n "$json_id" ]] || fail "latest.json is missing."
latest=$(gh api -H "Accept: application/octet-stream" "repos/$REPO/releases/assets/$json_id")

version=$(jq -r .version <<<"$latest")
[[ "$version" == "${TAG#v}" ]] || fail "latest.json is for $version, not ${TAG#v}."

for p in "${PLATFORMS[@]}"; do
  url=$(jq -r --arg p "$p" '.platforms[$p].url // empty' <<<"$latest")
  sig=$(jq -r --arg p "$p" '.platforms[$p].signature // empty' <<<"$latest")
  [[ -n "$url" && -n "$sig" ]] || fail "latest.json has no signed $p build."
  # A draft's own links ("untagged-…") stop working once it is published.
  [[ "$url" == "https://github.com/$REPO/releases/download/$TAG/"* ]] || fail "The $p link is wrong: $url."
  grep -qxF "${url##*/}" <<<"$names" || fail "${url##*/} isn't uploaded."
done
grep -q '\.dmg$' <<<"$names" || fail "The Mac download (.dmg) is missing."
echo "✓ $TAG is complete: ${PLATFORMS[*]}"

if [[ "${DRY_RUN:-}" == 1 ]]; then
  echo "Dry run: nothing changed."
  exit 0
fi
gh api -X PATCH "repos/$REPO/releases/$ID" -F draft=false -f make_latest=true --jq '"✓ public: " + .html_url'
