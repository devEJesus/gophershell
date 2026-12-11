#!/bin/sh
# Installs Gophershell for the current user: the binary in ~/.local/bin, plus a
# launcher entry and icon so desktops and Wayland compositors show the app icon.
# Run with --uninstall to remove the same files.
set -eu

here=$(cd "$(dirname "$0")" && pwd)
bin="${XDG_BIN_HOME:-$HOME/.local/bin}"
data="${XDG_DATA_HOME:-$HOME/.local/share}"
apps="$data/applications"
icons="$data/icons/hicolor"

if [ "${1:-}" = "--uninstall" ]; then
	rm -f "$bin/gophershell" "$apps/gophershell.desktop" \
		"$icons/256x256/apps/gophershell.png" "$icons/scalable/apps/gophershell.svg"
	echo "Gophershell removed. Your sessions and settings in ~/.config/gophershell are kept."
	exit 0
fi

install -Dm755 "$here/gophershell" "$bin/gophershell"
install -Dm644 "$here/gophershell.png" "$icons/256x256/apps/gophershell.png"
install -Dm644 "$here/gophershell.svg" "$icons/scalable/apps/gophershell.svg"
# Point Exec at the installed binary, so the launcher works even if ~/.local/bin is not on PATH.
sed "s|^Exec=.*|Exec=$bin/gophershell|" "$here/gophershell.desktop" > "$here/.gophershell.desktop.tmp"
install -Dm644 "$here/.gophershell.desktop.tmp" "$apps/gophershell.desktop"
rm -f "$here/.gophershell.desktop.tmp"

command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database -q "$apps" || true
command -v gtk-update-icon-cache >/dev/null 2>&1 && gtk-update-icon-cache -qtf "$icons" 2>/dev/null || true

echo "Gophershell installed to $bin/gophershell and added to your app launcher."
case ":$PATH:" in
*":$bin:"*) ;;
*) echo "Note: $bin is not on your PATH; the launcher entry still works." ;;
esac
