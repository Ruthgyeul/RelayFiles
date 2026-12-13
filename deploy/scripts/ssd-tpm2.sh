#!/usr/bin/env bash
# Unlock the SSD (setup-ssd.sh) with the TPM2 instead of the key file on the system disk
# (docs/deploy-ubuntu.md §2 "TPM2 자동 해제"). The TPM releases the key only while PCR 7
# (Secure Boot state and keys) matches the enrolment, so the SSD and the system disk taken
# together no longer carry their own key. The passphrase from setup-ssd.sh stays, and a
# recovery key is added.
#   sudo deploy/scripts/ssd-tpm2.sh check            # TPM, Secure Boot, libraries, key slots
#   sudo deploy/scripts/ssd-tpm2.sh enroll           # TPM2 + recovery key, crypttab → tpm2-device=auto
#   sudo deploy/scripts/ssd-tpm2.sh verify           # the TPM opens the volume (no unmount)
#   (reboot: the SSD must mount by itself)
#   sudo deploy/scripts/ssd-tpm2.sh remove-keyfile   # remove the key file slot and shred the file
#   sudo deploy/scripts/ssd-tpm2.sh reenroll         # after a firmware or Secure Boot change
#   sudo deploy/scripts/ssd-tpm2.sh disable          # back to the key file (while it still exists)
# Options: --pcrs <list> (default 7, as systemd-cryptenroll --tpm2-pcrs takes it).
# Every step can be run again.
set -euo pipefail
# shellcheck source=lib.sh
source "$(dirname "$0")/lib.sh"

NAME="relayfilesDB"
KEY=/etc/relayfiles/ssd.key
STATE=/etc/relayfiles/tpm2-unlock
CRYPTTAB=/etc/crypttab
PCRS="7"

usage() {
  grep -E '^#   sudo|^# Options' "$0" | sed 's/^# \{0,1\}//' >&2
  exit 1
}

COMMAND="${1:-}"
shift || true
while [ $# -gt 0 ]; do
  case "$1" in
    --pcrs)
      PCRS="${2:-}"
      shift 2
      ;;
    *) usage ;;
  esac
done
[[ "$PCRS" =~ ^[0-9]+(\+[0-9]+)*$ ]] || { echo "--pcrs takes PCR numbers joined by + (e.g. 7 or 0+7)." >&2; exit 1; }
[ "$(id -u)" -eq 0 ] || { echo "Run as root (sudo)." >&2; exit 1; }

# The crypttab line of the volume, its LUKS device and the boot this runs in.
crypttab_line() { grep -E "^${NAME}[[:space:]]" "$CRYPTTAB" | tail -n 1; }
LINE="$(crypttab_line || true)"
[ -n "$LINE" ] || { echo "No $NAME line in $CRYPTTAB: set the SSD up with setup-ssd.sh first." >&2; exit 1; }
UUID="$(awk '{print $2}' <<< "$LINE")"
[[ "$UUID" =~ ^UUID=[0-9a-fA-F-]+$ ]] || { echo "$CRYPTTAB names the device as $UUID; expected UUID=…" >&2; exit 1; }
DEVICE="/dev/disk/by-uuid/${UUID#UUID=}"
[ -b "$DEVICE" ] || { echo "The SSD ($DEVICE) is not connected." >&2; exit 1; }
BOOT_ID="$(cat /proc/sys/kernel/random/boot_id)"

has_token() { cryptsetup luksDump "$DEVICE" | grep -Eq "^[[:space:]]+[0-9]+: $1\$"; }
uses_tpm2() { [[ "$(crypttab_line)" == *tpm2-device=* ]]; }
tpm_opens() { cryptsetup open --test-passphrase --token-only --token-type systemd-tpm2 "$DEVICE" 2> /dev/null; }
# key_file_slot → the key slot the key file opens, or nothing.
key_file_slot() {
  [ -f "$KEY" ] || return 0
  cryptsetup open --test-passphrase --verbose --key-file "$KEY" "$DEVICE" 2>&1 | sed -nE 's/^Key slot ([0-9]+) unlocked\.$/\1/p'
}
# Key slots that no token owns: the key file and the passphrase.
plain_slots() {
  cryptsetup luksDump --dump-json-metadata "$DEVICE" | python3 -c '
import json, sys
meta = json.load(sys.stdin)
owned = {slot for token in meta["tokens"].values() for slot in token.get("keyslots", [])}
print("\n".join(slot for slot in meta["keyslots"] if slot not in owned))'
}

# set_crypttab KEYFILE OPTIONS → rewrites the volume's line, keeping a dated copy of the file.
set_crypttab() {
  local backup
  backup="$CRYPTTAB.relayfiles-$(date +%Y%m%d%H%M%S)"
  cp -p "$CRYPTTAB" "$backup"
  awk -v name="$NAME" -v uuid="$UUID" -v key="$1" -v opts="$2" '$1 == name { print name " " uuid " " key " " opts; next } { print }' "$backup" > "$CRYPTTAB"
  systemctl daemon-reload
  echo "  $CRYPTTAB: $(crypttab_line)   (previous: $backup)"
}

check() {
  local ok=true
  log "TPM2"
  if systemd-cryptenroll --tpm2-device=list 2> /dev/null | grep -q /dev/tpm; then
    systemd-cryptenroll --tpm2-device=list
  else
    echo "  No TPM2 found (or the tpm2-tss libraries are missing: apt install tpm2-tools)." >&2
    echo "  On the N95, turn on Intel PTT (firmware TPM) in the BIOS." >&2
    ok=false
  fi
  log "Secure Boot"
  if command -v mokutil > /dev/null; then
    mokutil --sb-state || true
    if ! mokutil --sb-state 2> /dev/null | grep -q enabled && [ "$PCRS" = "7" ]; then
      echo "  Secure Boot is off: PCR 7 then only records that, so a USB stick booted on this machine gets the key too." >&2
      echo "  Turn Secure Boot on before enrolling, or add PCRs (--pcrs 0+7, which a firmware update also changes)." >&2
    fi
  else
    echo "  mokutil missing (apt install mokutil): Secure Boot state unknown." >&2
  fi
  log "Volume $NAME ($DEVICE)"
  echo "  crypttab: $(crypttab_line)"
  if has_token systemd-tpm2; then echo "  TPM2 enrolled"; else echo "  TPM2 not enrolled"; fi
  if has_token systemd-recovery; then echo "  Recovery key enrolled"; else echo "  No recovery key"; fi
  if [ -f "$KEY" ]; then echo "  Key file $KEY opens slot $(key_file_slot || echo '?')"; else echo "  No key file on this machine"; fi
  echo "  Slots without a token (key file, passphrase): $(plain_slots | tr '\n' ' ')"
  [ "$ok" = true ]
}

enroll() {
  [ -f "$KEY" ] || { echo "No $KEY: enroll with the passphrase instead (reenroll asks for it)." >&2; exit 1; }
  check || { echo "Fix the TPM2 check above first." >&2; exit 1; }
  if has_token systemd-tpm2; then
    log "TPM2 already enrolled (reenroll replaces it)"
  else
    log "Enrol the TPM2 (PCRs $PCRS)"
    systemd-cryptenroll "$DEVICE" --unlock-key-file="$KEY" --tpm2-device=auto --tpm2-pcrs="$PCRS"
  fi
  if has_token systemd-recovery; then
    log "Recovery key already enrolled"
  else
    log "Recovery key: shown ONCE. Write it down and keep it off the server (password manager, paper)."
    systemd-cryptenroll "$DEVICE" --unlock-key-file="$KEY" --recovery-key
    read -r -p "Type 'saved' once the recovery key is stored: " answer
    [ "$answer" = "saved" ] || echo "Store it before going further: with the key file removed it is the way in when the TPM refuses." >&2
  fi
  tpm_opens || { echo "The TPM did not open the volume just after enrolling; crypttab unchanged." >&2; exit 1; }
  if uses_tpm2; then
    log "crypttab already unlocks with the TPM2"
  else
    log "crypttab: unlock with the TPM2 (the key file stays on disk until remove-keyfile)"
    set_crypttab none "luks,discard,nofail,tpm2-device=auto"
  fi
  printf 'enrolled_boot=%s\nenrolled_at=%s\n' "$BOOT_ID" "$(date -Is)" > "$STATE"
  log "Next: sudo $0 verify, then reboot"
}

verify() {
  uses_tpm2 || { echo "crypttab does not use the TPM2 yet: run enroll." >&2; exit 1; }
  log "The TPM opens $NAME (a test, the mounted volume is not touched)"
  tpm_opens || { echo "The TPM refused (PCRs changed?): run reenroll, or disable to go back to the key file." >&2; exit 1; }
  echo "  OK"
  grep -q '^verified_boot=' "$STATE" 2> /dev/null || printf 'verified_boot=%s\n' "$BOOT_ID" >> "$STATE"
  if [ "$(sed -n 's/^enrolled_boot=//p' "$STATE" 2> /dev/null)" = "$BOOT_ID" ]; then
    log "Next: sudo reboot; the SSD must be mounted afterwards without typing anything (findmnt $(env_value STORAGE_ROOT /mnt/relayfilesDB))"
  else
    log "Rebooted since enrolling and the TPM still opens it: sudo $0 remove-keyfile"
  fi
}

remove_keyfile() {
  local slot others mount
  [ -f "$KEY" ] || { log "No key file left"; return 0; }
  uses_tpm2 || { echo "crypttab still uses the key file: run enroll first." >&2; exit 1; }
  [ "$(sed -n 's/^enrolled_boot=//p' "$STATE" 2> /dev/null)" != "$BOOT_ID" ] || { echo "Reboot once after enrolling first: that is the test that matters." >&2; exit 1; }
  mount="$(env_value STORAGE_ROOT /mnt/relayfilesDB)"
  findmnt "$mount" > /dev/null || { echo "$mount is not mounted after the reboot: the TPM unlock did not work." >&2; exit 1; }
  tpm_opens || { echo "The TPM does not open the volume now." >&2; exit 1; }
  has_token systemd-recovery || { echo "No recovery key enrolled: run enroll (it adds one) first." >&2; exit 1; }
  slot="$(key_file_slot)"
  [ -n "$slot" ] || { echo "$KEY no longer opens the volume; nothing to remove from it." >&2; exit 1; }
  others="$(plain_slots | grep -vx "$slot" || true)"
  [ -n "$others" ] || echo "No passphrase slot besides the key file: the recovery key and the TPM2 remain." >&2
  echo "This removes key slot $slot (the key file) and shreds $KEY."
  echo "Afterwards the volume opens with the TPM2, the passphrase or the recovery key only."
  read -r -p "Type 'remove' to continue: " answer
  [ "$answer" = "remove" ] || { echo "Aborted."; exit 1; }
  log "Remove key slot $slot"
  cryptsetup luksRemoveKey --batch-mode "$DEVICE" "$KEY"
  log "Shred $KEY"
  shred -u "$KEY"
  log "Key slots and tokens now"
  cryptsetup luksDump "$DEVICE" | sed -n '/^Keyslots:/,/^Digests:/p'
  log "Make a new LUKS header backup (the old one still opens with the key file)"
  echo "  sudo cryptsetup luksHeaderBackup $DEVICE --header-backup-file /media/<USB>/relayfiles-luks-header.img"
}

reenroll() {
  local unlock=()
  [ -f "$KEY" ] && unlock=(--unlock-key-file="$KEY")
  log "Replace the TPM2 enrolment (PCRs $PCRS)"
  [ ${#unlock[@]} -gt 0 ] || echo "  Asks for the passphrase or the recovery key."
  systemd-cryptenroll "$DEVICE" "${unlock[@]}" --wipe-slot=tpm2 --tpm2-device=auto --tpm2-pcrs="$PCRS"
  tpm_opens || { echo "The TPM did not open the volume after enrolling." >&2; exit 1; }
  uses_tpm2 || set_crypttab none "luks,discard,nofail,tpm2-device=auto"
  log "Done: the next boot unlocks with the TPM2 again"
}

disable() {
  [ -f "$KEY" ] || { echo "No $KEY: the key file is gone, so the TPM2 (or the passphrase at boot) is the way in." >&2; exit 1; }
  [ -n "$(key_file_slot)" ] || { echo "$KEY does not open the volume." >&2; exit 1; }
  if uses_tpm2; then
    log "crypttab: unlock with the key file again (the TPM2 and recovery key slots stay)"
    set_crypttab "$KEY" "luks,discard,nofail"
  else
    log "crypttab already uses the key file"
  fi
  rm -f "$STATE"
}

case "$COMMAND" in
  check) check ;;
  enroll) enroll ;;
  verify) verify ;;
  remove-keyfile) remove_keyfile ;;
  reenroll) reenroll ;;
  disable) disable ;;
  *) usage ;;
esac
