#!/bin/sh
# From a checkout: links the mod into the Herdr app home, or copies it with --copy.
# Through `curl ... | sh`: downloads the mod, so no checkout is necessary.
set -e

archive=https://github.com/mo4islona/herdr-drove/archive/refs/heads/main.tar.gz

# The function makes sure that `sh` does not run a partial download of this script.
main() {
  home=${HERDR_APP_HOME:-$HOME/.config/herdr-app}
  dst=$home/mods/review

  if [ -e "$dst" ] && [ ! -L "$dst" ]; then
    echo "$dst exists and is not a link. Move it away first." >&2
    exit 1
  fi

  mkdir -p "$home/mods"

  # In a pipe, $0 is the name of the shell.
  case "$0" in
    *install.sh) install_checkout "$1" ;;
    *) install_download ;;
  esac

  echo "Installed to $dst. Herdr loads the mod on its next change."
}

install_checkout() {
  src=$(cd "$(dirname "$0")" && pwd)/review

  if [ "$1" = "--copy" ]; then
    rm -f "$dst"
    cp -R "$src" "$dst"
  else
    ln -sfn "$src" "$dst"
  fi
}

install_download() {
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT

  curl -fsSL "$archive" -o "$tmp/drove.tar.gz"
  tar -xzf "$tmp/drove.tar.gz" -C "$tmp" --strip-components=1

  rm -f "$dst"
  cp -R "$tmp/review" "$dst"
}

main "$@"
