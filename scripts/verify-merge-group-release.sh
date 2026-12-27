#!/bin/sh
# Return 0 only for a single, current, signed Changesets release PR whose tree
# exactly matches the merge group. All other groups need normal validation.
set -eu

case "$MERGE_BASE_REF" in
  refs/heads/*) base_branch=${MERGE_BASE_REF#refs/heads/} ;;
  *) exit 1 ;;
esac
case "$MERGE_HEAD_REF" in
  "refs/heads/gh-readonly-queue/$base_branch/pr-"*)
    suffix=${MERGE_HEAD_REF#"refs/heads/gh-readonly-queue/$base_branch/pr-"} ;;
  *) exit 1 ;;
esac
number=${suffix%%-*}
case "$number" in ''|*[!0-9]*) exit 1 ;; esac

test "$(git rev-parse HEAD)" = "$MERGE_HEAD_SHA"
test "$(git show -s --format=%P HEAD)" = "$CHANGESET_BASE"
tree=$(git show -s --format=%T HEAD)
pr=$(gh api "repos/$GITHUB_REPOSITORY/pulls/$number")
release_sha=$(printf '%s' "$pr" | jq -er --arg repo "$GITHUB_REPOSITORY" --arg base "$base_branch" '
  select(.state == "open" and .user.login == "github-actions[bot]"
    and .base.repo.full_name == $repo and .base.ref == $base
    and .head.repo.full_name == $repo and .head.ref == ("changeset-release/" + $base)
    and .commits == 1)
  | .head.sha
  | select(test("^[0-9a-f]{40}$"))
')
gh api "repos/$GITHUB_REPOSITORY/commits/$release_sha" |
  jq -e --arg base "$CHANGESET_BASE" --arg tree "$tree" '
    .author.login == "github-actions[bot]"
    and .commit.verification.verified == true
    and .commit.tree.sha == $tree
    and ([.parents[].sha] == [$base])
  ' >/dev/null
