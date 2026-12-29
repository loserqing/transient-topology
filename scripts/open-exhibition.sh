#!/bin/bash
set -euo pipefail

ART_CALIBRATION=0
ART_DRY_RUN=0
usage() {
  cat <<'HELP'
用法：bash scripts/open-exhibition.sh [--calibration] [--dry-run]
  新建 Google Chrome 的 C、B、A 三个窗口，并按坐标放置。
  --calibration  A 使用显式合成校准，不获取摄像头或提交观测。
  --dry-run      只打印地址/坐标，不启动浏览器或调用 AppleScript。
环境：PORT=18130
      A_BOUNDS=0,0,1920,1080
      B_BOUNDS=1920,0,3000,1920
      C_BOUNDS=3000,0,4920,1080
坐标为 macOS 桌面的 left,top,right,bottom（逻辑点）；B 默认竖屏。
默认 A 会尝试摄像头；只在现场已准备好时运行。详情见 docs/EXHIBITION.md。
HELP
}
for ART_ARG in "$@"; do
  case "$ART_ARG" in
    --calibration) ART_CALIBRATION=1 ;;
    --dry-run) ART_DRY_RUN=1 ;;
    -h|--help) usage; exit 0 ;;
    *) printf '未知参数：%s\n' "$ART_ARG" >&2; usage; exit 2 ;;
  esac
done
ART_PORT="${PORT:-18130}"
if [[ ! "$ART_PORT" =~ ^[0-9]+$ ]] || (( ART_PORT < 1 || ART_PORT > 65535 )); then
  printf 'PORT 必须为 1–65535。\n' >&2; exit 2
fi
ART_A="${A_BOUNDS:-0,0,1920,1080}"
ART_B="${B_BOUNDS:-1920,0,3000,1920}"
ART_C="${C_BOUNDS:-3000,0,4920,1080}"
for ART_BOUNDS in "$ART_A" "$ART_B" "$ART_C"; do
  if [[ ! "$ART_BOUNDS" =~ ^-?[0-9]+,-?[0-9]+,-?[0-9]+,-?[0-9]+$ ]]; then
    printf '窗口坐标格式无效：%s；应为 left,top,right,bottom。\n' "$ART_BOUNDS" >&2; exit 2
  fi
done
ART_BASE="http://127.0.0.1:$ART_PORT"
ART_A_URL="$ART_BASE/a.html"
if (( ART_CALIBRATION )); then ART_A_URL="$ART_A_URL?calibration=1"; fi
printf 'C %s/c.html [%s]\nB %s/b.html [%s]\nA %s [%s]\n总控 %s/admin.html\n' "$ART_BASE" "$ART_C" "$ART_BASE" "$ART_B" "$ART_A_URL" "$ART_A" "$ART_BASE"
if (( ART_DRY_RUN )); then exit 0; fi
if [[ ! -x /usr/bin/osascript ]]; then printf '此窗口启动器需要 macOS 与 Google Chrome。\n' >&2; exit 1; fi
if ! /usr/bin/curl --fail --silent --max-time 3 "$ART_BASE/api/state" >/dev/null; then
  printf '本机服务未就绪；先运行 scripts/start-exhibition.sh。\n' >&2; exit 1
fi
# All strings are passed as arguments, never interpolated into AppleScript source.
# The active Chrome profile retains the camera permission granted during setup.
/usr/bin/osascript - "$ART_BASE/c.html" "$ART_C" "$ART_BASE/b.html" "$ART_B" "$ART_A_URL" "$ART_A" <<'APPLESCRIPT'
on windowBounds(value)
  set AppleScript's text item delimiters to ","
  set parts to text items of value
  set AppleScript's text item delimiters to ""
  set coords to {}
  repeat with part in parts
    set end of coords to part as integer
  end repeat
  if (item 3 of coords) ≤ (item 1 of coords) or (item 4 of coords) ≤ (item 2 of coords) then error "窗口宽高必须为正。"
  return coords
end windowBounds
on run argv
  set cBounds to my windowBounds(item 2 of argv)
  set bBounds to my windowBounds(item 4 of argv)
  set aBounds to my windowBounds(item 6 of argv)
  tell application "Google Chrome"
    activate
    set cWindow to make new window
    set bounds of cWindow to cBounds
    set URL of active tab of cWindow to item 1 of argv
    set bWindow to make new window
    set bounds of bWindow to bBounds
    set URL of active tab of bWindow to item 3 of argv
    set aWindow to make new window
    set bounds of aWindow to aBounds
    set URL of active tab of aWindow to item 5 of argv
  end tell
end run
APPLESCRIPT
printf '三窗口已请求打开。新展场自动接纳；已有展场恢复上次开停状态，请在总控确认。\n'
