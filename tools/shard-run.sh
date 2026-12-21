#!/usr/bin/env bash
# 大规模分片验收 —— 把「跑整个空间」拆成可中断、可累加的工程动作
#
# 为什么需要脚本而不只是一个 npm script：
# 分片跑动辄几天，必须能：
#   - 断点续跑：跳过分片号里已经出过报告的那些
#   - 并行：多个分片进程同时跑（每个进程自带浏览器池）
#   - 汇总：跑完自动更新覆盖率与能力矩阵
#
# 用法：
#   ./tools/shard-run.sh 1 20          # 跑 1/20 分片（第 1 片，共 20 片）
#   ./tools/shard-run.sh all 20 4      # 起 4 个进程并行跑完 20 片
#   ./tools/shard-run.sh all 20 4 --tier anchors
#
# 参数：
#   $1  分片号，或 all
#   $2  分片总数
#   $3  并行进程数（默认 2）
#   $4+ 透传给 verify.mjs 的额外参数（例如 --tier anchors）
#
# 环境变量：
#   GOAT_SHARD_TIER  档位，默认 mega-full
#   GOAT_CONCURRENCY 单个进程内的浏览器并发，默认 8
#
# 属于：tools（靶场工具链）
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
cd "$ROOT"

TARGET="${1:-all}"
TOTAL="${2:-20}"
PARALLEL="${3:-2}"
shift 3 || true
EXTRA_ARGS=("$@")

# 浏览器版本：Chrome 147+ 的 Local Network Access 权限门会让页面到本机的
# 导航静默挂起，靶场因此默认使用已知可用的 Chromium（见 docs/known-gaps.md 第 7 条）。
# 需要换版本时设 CHROME_PATH。
TIER="${GOAT_SHARD_TIER:-mega-full}"
CONCURRENCY="${GOAT_CONCURRENCY:-8}"
REPORT_DIR="$ROOT/reports"

if ! [[ "$TOTAL" =~ ^[0-9]+$ ]] || [ "$TOTAL" -lt 1 ]; then
    echo "分片总数必须是正整数：$TOTAL" >&2
    exit 2
fi

# mega-full 必须带分片；anchors 也可以分片（只是没必要）
if [ "$TIER" = "mega-full" ] && [ -z "$TOTAL" ]; then
    echo "mega-full 档必须指定分片总数" >&2
    exit 2
fi

report_exists() {
    local index="$1"
    ls "$REPORT_DIR"/verify-report-"$TIER"-shard-"${index}"of"${TOTAL}"-*.json >/dev/null 2>&1
}

run_one() {
    local index="$1"
    if report_exists "$index"; then
        echo "[shard $index/$TOTAL] 已存在报告，跳过（断点续跑）"
        return 0
    fi
    echo "[shard $index/$TOTAL] 开始 $(date '+%H:%M:%S')"
    node tools/verify.mjs \
        --tier "$TIER" \
        --shard "$index/$TOTAL" \
        --concurrency "$CONCURRENCY" \
        "${EXTRA_ARGS[@]}" \
        > "$REPORT_DIR/shard-${index}of${TOTAL}.log" 2>&1 || true
    echo "[shard $index/$TOTAL] 结束 $(date '+%H:%M:%S') → $(tail -2 "$REPORT_DIR/shard-${index}of${TOTAL}.log" | tr '\n' ' ')"
}

mkdir -p "$REPORT_DIR"

if [ "$TARGET" = "all" ]; then
    # 有界并行：同一时刻最多 PARALLEL 个分片进程
    running=0
    for index in $(seq 1 "$TOTAL"); do
        run_one "$index" &
        running=$((running + 1))
        if [ "$running" -ge "$PARALLEL" ]; then
            wait -n || true
            running=$((running - 1))
        fi
    done
    wait
    node tools/coverage.mjs >/dev/null || true
    node tools/matrix.mjs >/dev/null 2>&1 || true
    echo "全部分片完成；覆盖率报告：reports/coverage-report.md"
else
    run_one "$TARGET"
fi
