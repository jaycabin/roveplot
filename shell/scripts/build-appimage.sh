#!/usr/bin/env bash
# 巡野 ROVEPLOT · 车端 AppImage 打包脚本（只在 GitHub Actions 的 ubuntu runner 上运行）。
#
# 用法：
#   build-appimage.sh <roverd 二进制> <runtime 文件> <输出 AppImage> <aarch64|x86_64> <appimagetool AppImage>
#
# 这是“空壳”AppImage：runtime + AppDir（AppRun、roverd、desktop、icon）+ SquashFS。
# 不依赖 dracut/Electron；AppRun 是 POSIX shell，载荷是静态 Go 二进制。
set -euo pipefail

if [ "$#" -ne 5 ]; then
  echo "usage: $0 <roverd-binary> <runtime> <output.AppImage> <aarch64|x86_64> <appimagetool.AppImage>" >&2
  exit 2
fi

APP_BIN="$1"
RUNTIME="$2"
OUT="$3"
TARGET_ARCH="$4"
APPIMAGETOOL="$5"

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
CAR_DIR="$(cd -- "$SCRIPT_DIR/../car" && pwd)"
PACKAGING="$CAR_DIR/packaging"

for f in "$APP_BIN" "$RUNTIME" "$APPIMAGETOOL"; do
  [ -f "$f" ] || { echo "missing required file: $f" >&2; exit 1; }
done
case "$TARGET_ARCH" in
  aarch64|x86_64) ;;
  *) echo "unsupported target arch: $TARGET_ARCH" >&2; exit 2 ;;
esac

WORK="$(mktemp -d "${TMPDIR:-/tmp}/roveplot-appimage.XXXXXX")"
trap 'rm -rf -- "$WORK"' EXIT

APPDIR="$WORK/roveplot-car.AppDir"
mkdir -p \
  "$APPDIR/usr/bin" \
  "$APPDIR/usr/share/applications" \
  "$APPDIR/usr/share/icons/hicolor/scalable/apps"

install -m 0755 "$APP_BIN" "$APPDIR/usr/bin/roverd"
install -m 0755 "$PACKAGING/AppRun" "$APPDIR/AppRun"
mkdir -p "$APPDIR/usr/pilot"
install -m 0644 "$CAR_DIR"/pilot/*.{py,html,sh} "$APPDIR/usr/pilot/"
install -m 0644 "$PACKAGING/roveplot-car.desktop" "$APPDIR/roveplot-car.desktop"
install -m 0644 "$PACKAGING/roveplot-car.desktop" "$APPDIR/usr/share/applications/roveplot-car.desktop"
install -m 0644 "$PACKAGING/roveplot.svg" "$APPDIR/roveplot.svg"
install -m 0644 "$PACKAGING/roveplot.svg" "$APPDIR/usr/share/icons/hicolor/scalable/apps/roveplot.svg"

# AppRun 只是入口，实际二进制要能在目标架构运行；构建机不执行这里的载荷。
mkdir -p "$(dirname -- "$OUT")"
rm -f -- "$OUT"

built=0

# 首选官方 appimagetool：提供正确的运行时定位、desktop/icon 元数据与签名扩展点。
# 通过 --runtime-file 明确指定目标架构 runtime，避免 appimagetool 选到 x86_64 runtime。
chmod +x "$APPIMAGETOOL"
if APPIMAGE_EXTRACT_AND_RUN=1 ARCH="$TARGET_ARCH" "$APPIMAGETOOL" \
    --runtime-file "$RUNTIME" --no-appstream --comp gzip "$APPDIR" "$OUT"; then
  built=1
else
  echo "appimagetool failed; falling back to manual runtime + SquashFS concatenation" >&2
fi

# 兜底：官方 type2 runtime 读取其自身后追加的 SquashFS。仍用官方 runtime，不手写 ELF。
if [ "$built" -ne 1 ]; then
  rm -f -- "$OUT"
  mksquashfs "$APPDIR" "$WORK/payload.squashfs" -root-owned -noappend -comp gzip -no-progress >/dev/null
  cat "$RUNTIME" "$WORK/payload.squashfs" > "$OUT"
fi

chmod +x "$OUT"
[ -s "$OUT" ] || { echo "failed to produce AppImage: $OUT" >&2; exit 1; }

# 基本校验：输出必须是可执行 ELF，且 ELF 架构与声明的 runtime 一致（只读 ELF 头，不执行载荷）。
# e_machine 位于 ELF64 头偏移 18（小端）：AArch64=0xB7，x86-64=0x3E。
node - "$OUT" "$TARGET_ARCH" <<'NODE'
const fs = require('fs');
const [file, arch] = process.argv.slice(2);
const fd = fs.openSync(file, 'r');
const head = Buffer.alloc(20);
fs.readSync(fd, head, 0, 20, 0);
fs.closeSync(fd);
if (head.toString('latin1', 0, 4) !== '\x7fELF') {
  console.error('not an ELF file:', file);
  process.exit(1);
}
const machine = head.readUInt16LE(18);
const want = arch === 'aarch64' ? 0xb7 : 0x3e;
if (machine !== want) {
  console.error(`ELF machine mismatch: got 0x${machine.toString(16)}, want 0x${want.toString(16)}`);
  process.exit(1);
}
console.log(`built ${file} (${arch})`);
NODE

ls -lh "$OUT"
