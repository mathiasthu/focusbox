#!/usr/bin/env bash
# Make a draft release public, but only when it is complete: the updater file has to list the
# Mac and the Windows build of this version, each signed for this version, and every file it
# points at has to be uploaded. Adds the checksums of the two downloads to the release text.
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
# Apps from 0.2.67 on refuse an update whose signature doesn't name its version
# (requireSignedVersion in tauri.conf.json). One like that would leave everyone behind. Every
# entry counts: an app looks for one with its installer type first ("darwin-aarch64-app").
while IFS= read -r p; do
  signed=$(jq -r --arg p "$p" '.platforms[$p].signature // "" | @base64d | split("\n")[] | select(startswith("trusted comment:"))
    | split("\t")[] | select(startswith("version:")) | ltrimstr("version:")' <<<"$latest" 2> /dev/null) || signed=""
  [[ "$signed" == "${TAG#v}" ]] || fail "The $p build is signed for version '${signed:-none}', not ${TAG#v}."
done < <(jq -r '.platforms | keys[]' <<<"$latest")
grep -q '\.dmg$' <<<"$names" || fail "The Mac download (.dmg) is missing."
echo "✓ $TAG is complete: ${PLATFORMS[*]}"

# Checksums of what people download by hand (the updater checks its own signature).
sums=""
while IFS=$'\t' read -r id digest name; do
  sum=$(gh api -H "Accept: application/octet-stream" "repos/$REPO/releases/assets/$id" | shasum -a 256 | cut -d' ' -f1)
  # GitHub keeps its own checksum of an upload: a download that broke off must not be listed.
  [[ "$digest" == - || "$digest" == "sha256:$sum" ]] || fail "$name came down damaged."
  sums+="$sum  $name"$'\n'
done < <(jq -r '.assets[] | select(.state == "uploaded" and (.name | test("\\.(dmg|exe)$"))) | "\(.id)\t\(.digest // "-")\t\(.name)"' <<<"$release")
HEADING="**Checksums (SHA-256)**"
body=$(jq -r '.body // ""' <<<"$release")
body="${body%%"$HEADING"*}" # a second run replaces the list
body="${body%"${body##*[![:space:]]}"}"$'\n\n'"$HEADING"$'\n\n```\n'"$sums"$'```\n\nTo check a download: `shasum -a 256 <file>` on a Mac, `Get-FileHash <file>` in PowerShell on Windows.\n'
echo "$sums"

if [[ "${DRY_RUN:-}" == 1 ]]; then
  echo "Dry run: nothing changed."
  exit 0
fi
gh api -X PATCH "repos/$REPO/releases/$ID" -F draft=false -f make_latest=true -f body="$body" --jq '"✓ public: " + .html_url'
