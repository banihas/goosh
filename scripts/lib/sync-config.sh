#!/usr/bin/env bash
# Shared parsing/validation for public VITE_* build configuration used by the
# desktop/release scripts. Only whitelisted public VITE_* keys are exported,
# and error messages name variables without ever printing their values.

PUBLIC_VITE_ENV_KEYS="VITE_SUPABASE_URL VITE_SUPABASE_ANON_KEY VITE_GOOSH_HOSTED VITE_GOOSH_ASK_ENABLED VITE_OPENROUTER_BASE_URL VITE_ELEVENLABS_BASE_URL"
SYNC_CONFIG_KEYS="VITE_SUPABASE_URL VITE_SUPABASE_ANON_KEY"

# Strip matching surrounding quotes from an env-file value and unescape basic
# backslash-escaped quotes/backslashes. Unquoted values are returned unchanged.
unquote_env_value() {
  local value="$1" quote rest out ch next
  if [ "${#value}" -lt 2 ]; then
    printf '%s' "$value"
    return
  fi
  quote="${value:0:1}"
  if [ "$quote" != '"' ] && [ "$quote" != "'" ]; then
    printf '%s' "$value"
    return
  fi
  if [ "${value: -1}" != "$quote" ]; then
    printf '%s' "$value"
    return
  fi
  rest="${value:1:${#value}-2}"
  out=""
  while [ -n "$rest" ]; do
    ch="${rest:0:1}"
    rest="${rest:1}"
    if [ "$ch" = '\' ] && [ -n "$rest" ]; then
      next="${rest:0:1}"
      if [ "$next" = '"' ] || [ "$next" = "'" ] || [ "$next" = '\' ]; then
        out+="$next"
        rest="${rest:1}"
        continue
      fi
    fi
    out+="$ch"
  done
  printf '%s' "$out"
}

# Export whitelisted public VITE_* keys from an env file, overriding any
# existing environment values (used for an explicit --env-file).
load_public_vite_env_file() {
  local file="$1" line key value
  while IFS= read -r line || [ -n "$line" ]; do
    line="${line%$'\r'}"
    case "$line" in
      ''|\#*) continue ;;
    esac
    key="${line%%=*}"
    value="${line#*=}"
    value="$(unquote_env_value "$value")"
    case " $PUBLIC_VITE_ENV_KEYS " in
      *" $key "*) export "$key=$value" ;;
    esac
  done < "$file"
}

sync_config_value_present() {
  local value="$1"
  [ -n "${value//[[:space:]]/}" ]
}

# Fill missing required sync keys from <root>/apps/web/.env.local, matching
# Vite's precedence (existing environment values win over the file). Values
# already exported stay untouched and are never printed.
load_sync_config_from_env_or_file() {
  local root="$1" file line key value
  file="$root/apps/web/.env.local"
  [ -f "$file" ] || return 0
  while IFS= read -r line || [ -n "$line" ]; do
    line="${line%$'\r'}"
    case "$line" in
      ''|\#*) continue ;;
    esac
    key="${line%%=*}"
    case " $SYNC_CONFIG_KEYS " in
      *" $key "*) ;;
      *) continue ;;
    esac
    value="$(unquote_env_value "${line#*=}")"
    if ! sync_config_value_present "${!key:-}"; then
      export "$key=$value"
    fi
  done < "$file"
}

# Print the space-separated sync keys that are unset or blank.
missing_sync_config_keys() {
  local key value missing=""
  for key in $SYNC_CONFIG_KEYS; do
    eval "value=\${${key}:-}"
    if ! sync_config_value_present "$value"; then
      missing="${missing:+$missing }$key"
    fi
  done
  printf '%s' "$missing"
}

print_sync_config_error() {
  local context="$1" missing="$2"
  cat >&2 <<EOF
${context}: error: missing required cloud sync configuration: ${missing}.
Desktop release builds must embed VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY so the installed app can sign in and sync.
Set both in the environment (GitHub Actions: repository vars or secrets), put them in apps/web/.env.local, or pass --env-file PATH.
For an explicit local-only build without sync, use scripts/build-desktop.sh --local-only.
See docs/releasing.md (values are never printed).
EOF
}
