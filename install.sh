#!/bin/sh
# Links the mod into the Herdr app home. Use --copy to copy instead of link.
set -e
home=${HERDR_APP_HOME:-$HOME/.config/herdr-app}
src=$(cd "$(dirname "$0")" && pwd)/review
dst=$home/mods/review

if [ -e "$dst" ] && [ ! -L "$dst" ]; then
  echo "$dst exists and is not a link. Move it away first." >&2
  exit 1
fi

if [ "$1" = "--copy" ]; then
  rm -f "$dst"
  cp -R "$src" "$dst"
else
  ln -sfn "$src" "$dst"
fi
echo "Installed to $dst. Herdr loads the mod on its next change."
