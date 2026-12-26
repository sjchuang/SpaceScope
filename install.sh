#!/bin/sh
# SpaceScope installer for macOS and Linux
#
#   curl -fsSL https://raw.githubusercontent.com/sjchuang/SpaceScope/main/install.sh | sh
#
# Builds the latest release from source into ~/.spacescope and adds a `spacescope`
# launcher to ~/.local/bin. Run it again to update. Requires git and Node.js 18+.
#
# Optional environment variables:
#   SPACESCOPE_VERSION  install a specific version, e.g. "0.1.0" (default: latest release)
#   SPACESCOPE_HOME     install location (default: ~/.spacescope)
#   SPACESCOPE_BIN_DIR  where to put the launcher (default: ~/.local/bin)

set -eu

REPO="sjchuang/SpaceScope"
INSTALL_DIR="${SPACESCOPE_HOME:-$HOME/.spacescope}"
BIN_DIR="${SPACESCOPE_BIN_DIR:-$HOME/.local/bin}"
APP_DIR="$INSTALL_DIR/app"

fail() {
    echo "SpaceScope installation failed: $*" >&2
    exit 1
}

command -v git >/dev/null 2>&1 || fail "git is required (https://git-scm.com)."
command -v node >/dev/null 2>&1 || fail "Node.js 18+ is required (https://nodejs.org)."
command -v npm >/dev/null 2>&1 || fail "npm is required (it ships with Node.js)."

NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]')
[ "$NODE_MAJOR" -ge 18 ] || fail "Node.js 18+ is required, found $(node -v)."

if [ -n "${SPACESCOPE_VERSION:-}" ]; then
    TAG="v${SPACESCOPE_VERSION#v}"
else
    echo "Looking up the latest SpaceScope release..."
    TAG=$(curl -fsSL -H 'User-Agent: SpaceScope-Installer' \
        "https://api.github.com/repos/$REPO/releases/latest" |
        sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)
    [ -n "$TAG" ] || fail "could not determine the latest release."
fi

echo "Fetching SpaceScope $TAG..."
rm -rf "$APP_DIR.new"
mkdir -p "$INSTALL_DIR"
git -c advice.detachedHead=false clone --quiet --depth 1 --branch "$TAG" \
    "https://github.com/$REPO.git" "$APP_DIR.new" || fail "could not download $TAG."

# Runs one step quietly: npm prints pages of warnings about packages of packages that mean
# nothing to someone installing an app. The output is kept, and shown only when the step fails.
LOG="$INSTALL_DIR/install.log"
: >"$LOG"
run_step() {
    label=$1
    shift
    printf '%s' "$label"
    ( cd "$APP_DIR.new" && "$@" ) >>"$LOG" 2>&1 &
    pid=$!
    waited=0
    while kill -0 "$pid" 2>/dev/null; do
        sleep 1
        waited=$((waited + 1))
        [ $((waited % 5)) -eq 0 ] && printf '.'
    done
    if wait "$pid"; then
        echo " done (${waited}s)"
    else
        echo " failed"
        echo "" >&2
        tail -n 40 "$LOG" >&2
        fail "$label did not finish. The full output is in $LOG"
    fi
}

echo "This takes a few minutes. A dot appears every 5 seconds while it works."
run_step "[1/2] Downloading dependencies" npm install --no-audit --no-fund --loglevel=error
run_step "[2/2] Building" npm run build

rm -rf "$APP_DIR"
mv "$APP_DIR.new" "$APP_DIR"

mkdir -p "$BIN_DIR"
cat >"$BIN_DIR/spacescope" <<LAUNCHER
#!/bin/sh
cd "$APP_DIR" && exec ./node_modules/.bin/electron . "\$@"
LAUNCHER
chmod +x "$BIN_DIR/spacescope"

# Application menu entry on Linux desktops
if [ "$(uname -s)" = "Linux" ]; then
    APPS_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
    mkdir -p "$APPS_DIR"
    cat >"$APPS_DIR/spacescope.desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Name=SpaceScope
Comment=Disk usage visualizer
Exec="$BIN_DIR/spacescope"
Icon=$APP_DIR/assets/icon.png
Terminal=false
Categories=Utility;System;
DESKTOP
fi

echo ""
echo "SpaceScope $TAG installed. Start it with: spacescope"
case ":$PATH:" in
    *":$BIN_DIR:"*) ;;
    *) echo "Note: $BIN_DIR is not on your PATH. Add it, or run $BIN_DIR/spacescope directly." ;;
esac
