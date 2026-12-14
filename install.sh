#!/usr/bin/env bash
# 安装 dolphink4agent：SKILL.md 装到 ~/.claude/skills/dolphink4agent，CLI 软链到 PATH。
# 用法：./install.sh [--no-link]
set -euo pipefail

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SKILLS_DIR="${CLAUDE_SKILLS_DIR:-$HOME/.claude/skills}"
SKILL_DIR="$SKILLS_DIR/dolphink4agent"

if ! command -v node >/dev/null 2>&1; then
  echo "未找到 node，需要 Node 18 或更高版本。" >&2
  exit 1
fi
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 18 ]; then
  echo "Node 版本过低：$(node -v)，需要 18 或更高（内置 fetch/FormData）。" >&2
  exit 1
fi

mkdir -p "$SKILL_DIR"
cp "$SRC/SKILL.md" "$SKILL_DIR/SKILL.md"
chmod +x "$SRC/bin/dolphink.mjs"
echo "已安装 skill：$SKILL_DIR/SKILL.md"

if [ "${1:-}" = "--no-link" ]; then
  echo "跳过软链。直接用：node $SRC/bin/dolphink.mjs"
  exit 0
fi

for dir in /usr/local/bin "$HOME/.local/bin"; do
  mkdir -p "$dir" 2>/dev/null || continue
  [ -w "$dir" ] || continue
  ln -sf "$SRC/bin/dolphink.mjs" "$dir/dolphink" || continue
  echo "已软链：$dir/dolphink -> $SRC/bin/dolphink.mjs"
  case ":$PATH:" in
    *":$dir:"*) ;;
    *) echo "注意：$dir 不在 PATH 里，请先加入 PATH。" ;;
  esac
  exit 0
done

echo "没有可写的 bin 目录，跳过软链。直接用：node $SRC/bin/dolphink.mjs" >&2
