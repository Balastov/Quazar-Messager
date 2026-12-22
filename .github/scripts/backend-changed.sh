#!/usr/bin/env bash
# Решает, нужны ли тесты бэкенда: сравнивает HEAD с последним проверенным коммитом.
# Тесты не нужны, только если менялись лишь сайт, документы и клиенты (web/, docs/, desktop/,
# android/, ios/, mobile/, *.md). web/package.json — исключение: test_news сверяет с ним
# deploy/release-notes.json. Любая неясность (нет базы, не нашлась, ручной запуск) — гоняем всё.
#
# Вход (переменные окружения):
#   BASE      — коммит для сравнения, «all» — гонять всё (так его передаёт deploy.yml);
#   EVENT     — github.event_name; PR_BASE — base.sha пулл-реквеста;
#   BRANCH    — ветка пуша; WORKFLOW — файл этого набора тестов (для поиска прошлого зелёного прогона).
# Выход: backend=true|false в $GITHUB_OUTPUT (или в stdout).
set -euo pipefail

decide() { echo "backend=$1" >> "${GITHUB_OUTPUT:-/dev/stdout}"; echo "Backend tests: $1 ($2)"; exit 0; }

base="${BASE:-}"
if [ -z "$base" ]; then
  case "${EVENT:-}" in
    pull_request) base="${PR_BASE:-}" ;;
    push)
      # Последний зелёный прогон на этой ветке: всё, что было до него, уже проверено.
      base=$(gh api "repos/$GITHUB_REPOSITORY/actions/workflows/${WORKFLOW:-tests.yml}/runs?event=push&status=success&branch=${BRANCH}&per_page=1" \
        --jq '.workflow_runs[0].head_sha // empty' 2>/dev/null || true) ;;
  esac
fi
[ -n "$base" ] && [ "$base" != all ] || decide true "no verified base"
git cat-file -e "$base^{commit}" 2>/dev/null || decide true "base $base is not in history"
git merge-base --is-ancestor "$base" HEAD || decide true "base $base is not an ancestor of HEAD"

changed=$(git diff --name-only "$base" HEAD)
backend=$( { printf '%s\n' "$changed" | grep -vE '^(web|docs|desktop|android|ios|mobile|sso)/|\.md$' || true
             printf '%s\n' "$changed" | grep -xF 'web/package.json' || true; } | grep -v '^$' || true)
if [ -n "$backend" ]; then
  printf 'Changed outside web/docs since %s:\n%s\n' "$base" "$backend" | head -40 || true
  decide true "backend-relevant changes since $base"
fi
decide false "only web/docs/clients changed since $base"
