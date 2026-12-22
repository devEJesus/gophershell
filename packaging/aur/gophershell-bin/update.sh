#!/bin/sh
# Bump this package to a released version: ./update.sh 0.13.0
# Rewrites pkgver, resets pkgrel and the checksums, and regenerates .SRCINFO.
# Then copy PKGBUILD and .SRCINFO into the AUR clone, commit and push.
set -eu
ver="${1:?usage: update.sh <version without v>}"
cd "$(dirname "$0")"
base=https://github.com/devEJesus/gophershell
tar_sum=$(curl -fsSL "$base/releases/download/v$ver/SHA256SUMS" | awk '/linux-amd64.tar.gz/ {print $1}')
lic_sum=$(curl -fsSL "https://raw.githubusercontent.com/devEJesus/gophershell/v$ver/LICENSE" | sha256sum | cut -d' ' -f1)
[ -n "$tar_sum" ] || { echo "no linux checksum for v$ver" >&2; exit 1; }
sed -i -e "s/^pkgver=.*/pkgver=$ver/" -e "s/^pkgrel=.*/pkgrel=1/" PKGBUILD
sed -i -e "0,/^sha256sums=('[0-9a-f]*'/s//sha256sums=('$tar_sum'/" -e "s/^            '[0-9a-f]\{64\}')/            '$lic_sum')/" PKGBUILD
makepkg --printsrcinfo > .SRCINFO
echo "PKGBUILD and .SRCINFO now at $ver"
