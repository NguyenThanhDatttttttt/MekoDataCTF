#!/usr/bin/env bash
set -Eeuo pipefail

# Linux equivalent of KHOI-DONG-LAI-MEKO.bat.
# Run from anywhere: this script resolves all paths from its own location.
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
FORCAD="$ROOT/platform/ForcAD-demo"
COMPOSE_FILE="$FORCAD/docker-compose.yml"
COLLECTOR="$FORCAD/collect_checker.py"
LAB="meko_boutique"
WEB_URL="http://127.0.0.1:18080/"
PROJECT_NAME="${COMPOSE_PROJECT_NAME:-mekodatctf-dat}"
LOG_DIR="$ROOT/khoi-dong/logs"
COLLECTOR_LOG="$LOG_DIR/meko-boutique-collector.log"
COLLECTOR_PID_FILE="$LOG_DIR/meko-boutique-collector.pid"
COMPOSE_STARTED=0

fail() {
  printf 'LỖI: %s\n' "$*" >&2
  exit 1
}

compose() {
  COMPOSE_PROJECT_NAME="$PROJECT_NAME" docker compose -p "$PROJECT_NAME" -f "$COMPOSE_FILE" "$@"
}

cleanup_after_failure() {
  exit_code=$?
  if [[ "$exit_code" != 0 && "$COMPOSE_STARTED" == 1 ]]; then
    trap - EXIT
    printf 'Khởi động không hoàn tất; dừng các container của lần chạy này, giữ nguyên dữ liệu.\n' >&2
    compose stop >/dev/null 2>&1 || true
  fi
}
trap cleanup_after_failure EXIT

printf '%s\n' '============================================================' \
  '  KHỞI ĐỘNG MEKO BOUTIQUE (LINUX)' \
  '============================================================'

command -v docker >/dev/null 2>&1 || fail 'Chưa cài Docker CLI.'
command -v python3 >/dev/null 2>&1 || fail 'Chưa cài Python 3.'
docker info >/dev/null 2>&1 || fail 'Docker Engine chưa chạy hoặc tài khoản hiện tại chưa có quyền dùng Docker.'
[[ -f "$COMPOSE_FILE" ]] || fail "Không tìm thấy $COMPOSE_FILE"
[[ -f "$COLLECTOR" ]] || fail "Không tìm thấy $COLLECTOR"

# Use a checkout-specific Compose project name by default. If explicitly overridden
# to the shared "forcad-demo" name, do not replace containers from a sibling checkout.
if [[ "$PROJECT_NAME" == "forcad-demo" ]]; then
  while IFS= read -r container_id; do
    [[ -n "$container_id" ]] || continue
    working_dir="$(docker inspect --format '{{ index .Config.Labels "com.docker.compose.project.working_dir" }}' "$container_id" 2>/dev/null || true)"
    if [[ -n "$working_dir" && "$(realpath -m "$working_dir")" != "$FORCAD" ]]; then
      fail "Compose project '$PROJECT_NAME' đang thuộc checkout khác: $working_dir. Hãy dừng stack đó trước khi chạy script này để tránh thay thế nhầm container."
    fi
  done < <(docker ps -q --filter "label=com.docker.compose.project=$PROJECT_NAME")
fi

# A separate Compose project name still cannot share the published web port.
while IFS= read -r container_id; do
  [[ -n "$container_id" ]] || continue
  working_dir="$(docker inspect --format '{{ index .Config.Labels "com.docker.compose.project.working_dir" }}' "$container_id" 2>/dev/null || true)"
  if [[ -n "$working_dir" && "$(realpath -m "$working_dir")" != "$FORCAD" ]]; then
    fail "Cổng 18080 đang được ForcAD từ checkout khác sử dụng: $working_dir. Hãy dừng stack đó trước khi chạy script này."
  fi
done < <(docker ps -q --filter publish=18080)

compose config --quiet || fail 'docker-compose.yml không hợp lệ hoặc thiếu file cấu hình.'

printf '[1/5] Docker Engine: OK\n'
printf '[2/5] Dựng và bật ForcAD containers...\n'
COMPOSE_STARTED=1
compose up -d --build || fail 'Không khởi động được Docker Compose; xem lỗi phía trên.'

printf '[3/5] Chờ PostgreSQL sẵn sàng...\n'
db_ready=0
for attempt in $(seq 1 30); do
  if compose exec -T postgres pg_isready -U forcad >/dev/null 2>&1; then
    db_ready=1
    break
  fi
  sleep 2
done
[[ "$db_ready" == 1 ]] || fail 'PostgreSQL chưa sẵn sàng sau 60 giây. Xem: docker compose logs postgres'

printf 'Chờ initializer tạo schema và dữ liệu nền...\n'
db_initialized=0
for attempt in $(seq 1 90); do
  game_config_count="$(compose exec -T postgres psql -X -qAt -U forcad -d forcad \
    -c 'SELECT COUNT(id) FROM GameConfig' 2>/dev/null || true)"
  if [[ "$game_config_count" =~ ^[1-9][0-9]*$ ]]; then
    db_initialized=1
    break
  fi
  sleep 2
done
[[ "$db_initialized" == 1 ]] || {
  compose logs --tail=80 initializer >&2 || true
  fail 'Initializer chưa tạo xong schema cơ sở sau 180 giây; xem log initializer phía trên.'
}

printf '[4/5] Cập nhật schema Meko Boutique...\n'
compose exec -T ticker python /app/scripts/setup_round1.py \
  || fail 'Không cập nhật được schema; xem log ticker và PostgreSQL.'

printf '[5/5] Bật collector và mở trang điều khiển...\n'
mkdir -p "$LOG_DIR"
existing_collector=''
for proc_dir in /proc/[0-9]*; do
  [[ -r "$proc_dir/cmdline" ]] || continue
  cmdline="$(tr '\0' ' ' < "$proc_dir/cmdline" 2>/dev/null || true)"
  [[ "$cmdline" == *"$COLLECTOR"* ]] || continue
  pid="${proc_dir##*/}"
  running_lab="$(tr '\0' '\n' < "$proc_dir/environ" 2>/dev/null | sed -n 's/^MEKO_LAB=//p' | head -n 1 || true)"
  if [[ "$running_lab" == "$LAB" ]]; then
    existing_collector="$pid"
    break
  fi
  fail "Đang có collector PID $pid cho lab '${running_lab:-mặc định khác}'. Hãy dừng collector đó trước khi bật '$LAB'."
done

if [[ -n "$existing_collector" ]]; then
  printf 'Collector Meko Boutique đã chạy (PID %s).\n' "$existing_collector"
else
  collector_pid="$(MEKO_LAB="$LAB" python3 - "$LAB" "$COLLECTOR" "$COLLECTOR_LOG" "$ROOT" <<'PY'
import os
import subprocess
import sys

lab, script, log_path, workdir = sys.argv[1:]
env = os.environ.copy()
env['MEKO_LAB'] = lab
env['PYTHONUNBUFFERED'] = '1'
with open(log_path, 'ab', buffering=0) as log_file:
    process = subprocess.Popen(
        [sys.executable, script],
        cwd=workdir,
        env=env,
        stdin=subprocess.DEVNULL,
        stdout=log_file,
        stderr=subprocess.STDOUT,
        start_new_session=True,
        close_fds=True,
    )
print(process.pid)
PY
  )"
  printf '%s\n' "$collector_pid" > "$COLLECTOR_PID_FILE"
  sleep 1
  if ! kill -0 "$collector_pid" 2>/dev/null; then
    tail -n 30 "$COLLECTOR_LOG" >&2 || true
    fail 'Collector thoát ngay sau khi khởi động; xem log ở trên.'
  fi
  printf 'Collector đang chạy nền (PID %s); log: %s\n' "$collector_pid" "$COLLECTOR_LOG"
fi

if [[ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]] && command -v xdg-open >/dev/null 2>&1; then
  xdg-open "$WEB_URL" >/dev/null 2>&1 &
else
  printf 'Trang điều khiển: %s\n' "$WEB_URL"
fi

COMPOSE_STARTED=0
printf '%s\n' '============================================================' \
  '  ĐÃ GỬI LỆNH KHỞI ĐỘNG MEKO BOUTIQUE.' \
  '  Collector chạy nền; xem log trong khoi-dong/logs/.' \
  '  Trên trang quản trị, chuẩn bị Meko Boutique rồi bấm Bắt đầu.' \
  '============================================================'
