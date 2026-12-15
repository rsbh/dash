#!/bin/sh
# The dash installer, for macOS and Linux.
#
#   curl -LsSf https://github.com/rsbh/dash/releases/latest/download/dash-installer.sh | sh
#
# Each release carries a copy of this script with its version filled in
# (dash-installer.sh), so a release's installer installs that release. This
# copy, in the repository, installs the latest one.
#
# It downloads the archive for this machine, checks it against the release's
# checksums.txt, and installs:
#
#   ~/.local/bin/dash                 the dash command
#   ~/.local/libexec/dash/dash        the program it runs
#
# Then, unless ~/.local/bin is already on PATH (or --no-modify-path), it writes
# ~/.local/bin/env and sources it from your shell's startup files, so new
# shells find dash. The dash command keeps shell-style calls (`dash -c ...`,
# scripts) going to your system's dash shell.
#
# Needs: curl or wget, tar, and sha256sum or shasum.

set -eu

# Filled in when the installer is attached to a release; empty means latest.
INSTALLER_VERSION=''

RELEASES=${DASH_RELEASES_URL:-https://github.com/rsbh/dash/releases}
SUPPORTED='darwin-arm64, darwin-x64, linux-x64, linux-arm64'

usage() {
  cat <<'EOF'
dash installer

Usage: dash-installer.sh [options]

Options:
  --no-modify-path   do not add the install folder to PATH in shell startup files
  -q, --quiet        print only errors
  -h, --help         show this help

Environment:
  DASH_VERSION          the release to install, such as 0.2.0 (default: this installer's, else the latest)
  DASH_INSTALL_DIR      where the dash command goes (default: $XDG_BIN_HOME, else ~/.local/bin)
  DASH_NO_MODIFY_PATH   1: same as --no-modify-path

Pass options through a pipe with sh -s --, for example:
  curl -LsSf https://github.com/rsbh/dash/releases/latest/download/dash-installer.sh | sh -s -- --no-modify-path
EOF
}

quiet=0
modify_path=1
case ${DASH_NO_MODIFY_PATH:-} in '' | 0) ;; *) modify_path=0 ;; esac
for arg in "$@"; do
  case $arg in
    --no-modify-path) modify_path=0 ;;
    -q | --quiet) quiet=1 ;;
    -h | --help)
      usage
      exit 0
      ;;
    *)
      printf 'dash installer: unknown option %s (see --help)\n' "$arg" >&2
      exit 2
      ;;
  esac
done

say() { [ "$quiet" = 1 ] || printf '%s\n' "$*"; }
fail() {
  printf 'dash installer: %s\n' "$*" >&2
  exit 1
}

# The release target for this machine, such as darwin-arm64.
detect_target() {
  os=$(uname -s)
  arch=$(uname -m)
  case $os in
    Darwin) os=darwin ;;
    Linux) os=linux ;;
    *) fail "$os is not supported (supported: $SUPPORTED)" ;;
  esac
  case $arch in
    arm64 | aarch64) arch=arm64 ;;
    x86_64 | amd64) arch=x64 ;;
    *) fail "$os on $arch is not supported (supported: $SUPPORTED)" ;;
  esac
  # A shell running under Rosetta reports x86_64 on Apple Silicon.
  if [ "$os" = darwin ] && [ "$arch" = x64 ] &&
    [ "$(sysctl -n hw.optional.arm64 2>/dev/null || true)" = 1 ]; then
    arch=arm64
  fi
  printf '%s-%s\n' "$os" "$arch"
}

# download <url> <file>: gives up on a connection that stalls for 30 s.
download() {
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --retry 2 --connect-timeout 15 --speed-limit 1 --speed-time 30 -o "$2" "$1"
  elif command -v wget >/dev/null 2>&1; then
    wget -q --timeout=30 --tries=3 -O "$2" "$1"
  else
    fail 'needs curl or wget to download'
  fi
}

# sha256 <file>: its SHA-256, in hex.
sha256() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | cut -d ' ' -f 1
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | cut -d ' ' -f 1
  else
    fail 'needs sha256sum or shasum to check the download'
  fi
}

# add_line <file> <line>: appends the line unless the file has it already.
add_line() {
  if [ -f "$1" ] && grep -qxF "$2" "$1"; then return 0; fi
  mkdir -p "$(dirname "$1")"
  printf '\n%s\n' "$2" >>"$1"
  say "  added to $1"
}

# The text, escaped for a double-quoted string in sh (\ " $ `) or fish (\ " $).
sh_escape() { printf '%s' "$1" | sed 's/[\\"$`]/\\&/g'; }
fish_escape() { printf '%s' "$1" | sed 's/[\\"$]/\\&/g'; }

# Writes <dir>/env (and env.fish) and sources it from the shells' startup files.
add_to_path() {
  dir=$1
  # In the files, $HOME stays a variable when the folder is under it; the
  # rest of the path is literal, whatever characters it has.
  case $dir in
    "$HOME"/*)
      rest=${dir#"$HOME"}
      sh_path="\$HOME$(sh_escape "$rest")"
      fish_path="\$HOME$(fish_escape "$rest")"
      ;;
    *)
      sh_path=$(sh_escape "$dir")
      fish_path=$(fish_escape "$dir")
      ;;
  esac
  cat >"$dir/env" <<EOF
#!/bin/sh
# Added by the dash installer: puts the dash folder on PATH once.
case ":\${PATH}:" in
  *:"$sh_path":*) ;;
  *) export PATH="$sh_path:\$PATH" ;;
esac
EOF
  cat >"$dir/env.fish" <<EOF
# Added by the dash installer: puts the dash folder on PATH once.
if not contains "$fish_path" \$PATH
  set -x PATH "$fish_path" \$PATH
end
EOF
  line=". \"$sh_path/env\""
  say ''
  say "Adding $dir to PATH:"
  add_line "$HOME/.profile" "$line"
  for rc in "$HOME/.bashrc" "$HOME/.bash_profile"; do
    [ -f "$rc" ] && add_line "$rc" "$line"
  done
  zdot=${ZDOTDIR:-$HOME}
  if [ -f "$zdot/.zshrc" ] || [ "$(basename "${SHELL:-}")" = zsh ]; then
    add_line "$zdot/.zshrc" "$line"
  fi
  if [ -d "$HOME/.config/fish" ] || [ "$(basename "${SHELL:-}")" = fish ]; then
    add_line "$HOME/.config/fish/conf.d/dash.env.fish" "source \"$fish_path/env.fish\""
  fi
}

target=$(detect_target)
archive="dash-$target.tar.gz"

version=${DASH_VERSION:-$INSTALLER_VERSION}
version=${version#v}
if [ -n "$version" ]; then
  base="$RELEASES/download/v$version"
  label="dash $version"
else
  base="$RELEASES/latest/download"
  label='the latest dash'
fi

install_dir=${DASH_INSTALL_DIR:-${XDG_BIN_HOME:-$HOME/.local/bin}}

tmp=$(mktemp -d 2>/dev/null || mktemp -d -t dash-install)
trap 'rm -rf "$tmp"' EXIT INT TERM

say "Downloading $label for $target"
download "$base/$archive" "$tmp/$archive" || fail "could not download $base/$archive"
download "$base/checksums.txt" "$tmp/checksums.txt" ||
  fail "could not download $base/checksums.txt"

expected=$(awk -v f="$archive" '$2 == f { print $1 }' "$tmp/checksums.txt")
[ -n "$expected" ] || fail "checksums.txt has no entry for $archive"
actual=$(sha256 "$tmp/$archive")
if [ "$actual" != "$expected" ]; then
  rm -f "$tmp/$archive"
  fail "checksum mismatch for $archive (expected $expected, got $actual): nothing was installed"
fi

mkdir "$tmp/unpacked"
tar -xzf "$tmp/$archive" -C "$tmp/unpacked"
[ -f "$tmp/unpacked/bin/dash" ] && [ -f "$tmp/unpacked/libexec/dash/dash" ] ||
  fail "$archive does not contain bin/dash and libexec/dash/dash"

say "Installing to $install_dir"
mkdir -p "$install_dir"
# The launcher finds the program from its own physical path, so the program
# goes beside the folder the install folder really is (it may be a link).
real_dir=$(cd -P "$install_dir" && pwd) || fail "cannot open $install_dir"
program_dir="$(dirname "$real_dir")/libexec/dash"
for dest in "$install_dir/dash" "$program_dir/dash"; do
  [ -d "$dest" ] && fail "$dest is a folder: move it away, then run the installer again"
done
mkdir -p "$program_dir"

# Copy next to the destination, then rename over it: never a half-written dash.
cp "$tmp/unpacked/libexec/dash/dash" "$program_dir/.dash.new"
chmod 755 "$program_dir/.dash.new"
mv -f "$program_dir/.dash.new" "$program_dir/dash"
cp "$tmp/unpacked/bin/dash" "$install_dir/.dash.new"
chmod 755 "$install_dir/.dash.new"
mv -f "$install_dir/.dash.new" "$install_dir/dash"

installed=$("$install_dir/dash" --version 2>&1) ||
  fail "installed $install_dir/dash, but it does not run: $installed"
say "  dash $installed"
say "everything's installed!"

case ":$PATH:" in
  *":$install_dir:"*)
    found=$(command -v dash 2>/dev/null || true)
    if [ -n "$found" ] && [ "$found" != "$install_dir/dash" ]; then
      say ''
      say "Note: $found comes first on your PATH, so \`dash\` runs that one."
      say "Put $install_dir before it in PATH to run the dashboard as \`dash\`."
    fi
    ;;
  *)
    if [ "$modify_path" = 1 ]; then
      add_to_path "$install_dir"
      say ''
      say 'To use dash now, restart your shell or run:'
      say "  . \"$install_dir/env\"            (sh, bash, zsh)"
      say "  source \"$install_dir/env.fish\"  (fish)"
    else
      say ''
      say "$install_dir is not on your PATH. Add it to use dash:"
      say "  export PATH=\"$install_dir:\$PATH\""
    fi
    ;;
esac
