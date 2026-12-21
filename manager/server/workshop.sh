#!/bin/bash
# Invoked by the manager in the Wine image as the regular game user.
set -euo pipefail
cd /palworld
mods=Pal/Binaries/Win64/Mods
paks=Pal/Content/Paks
root=.manager-updates
action=$1
shift
if [[ $action == inspect ]]; then
    cd "$mods"
    for info in Workshop/[0-9]*/Info.json; do
        [[ -f $info && ! -L $info ]] || continue
        dir=$(dirname "$info")
        id=$(basename "$dir")
        [[ $id =~ ^[0-9]+$ && ! -L $dir ]] || continue
        manifests=("$dir"/.DepotDownloader/1623730_*.manifest)
        manifest=-
        if [[ -f ${manifests[0]} && ${#manifests[@]} == 1 ]]; then
            manifest=$(basename "${manifests[0]}" .manifest)
            manifest=${manifest#1623730_}
        fi
        printf '%s %s ' "$id" "$manifest"
        base64 -w0 "$info"
        echo
    done
    exit
fi
[[ $1 =~ ^[a-f0-9-]{36}$ ]]
work=$root/$1
shift
paths=("$mods" "$paks/~WorkshopMods" "$paks/LogicMods" "$paks/~mods")
case "$action" in
  init)
    umask 077
    mkdir -p "$root"
    [[ ! -L $root ]]
    mkdir "$work" "$work/new"
    ;;
  prepare)
    id=$1 pkg=$2 manifest=$3
    old="$mods/Workshop/$id"
    new="$work/new/$id"
    runtime="$mods/NativeMods/UE4SS/Mods/$pkg"
    [[ $pkg != UE4SSExperimentalPW ]] || runtime="$mods/NativeMods/UE4SS"
    [[ -s "$new/Info.json" && -f "$new/.DepotDownloader/1623730_$manifest.manifest" ]]
    [[ -z $(find "$new" "$old" -type l -print -quit) ]]
    # Never replace a hand-patched script. Carry local user settings across releases.
    while IFS= read -r -d '' path; do
        rel=${path#"$old/"}
        dest="$new/$rel"
        live="$runtime/$rel"
        case "$rel" in
          PalSchema/*) live="$mods/NativeMods/UE4SS/Mods/PalSchema/mods/$pkg/${rel#PalSchema/}" ;;
        esac
        src=$path
        if [[ -f "$live" ]] && ! cmp -s "$path" "$live"; then
            src=$live
        fi
        case "${rel,,}" in
          */config.lua|config.lua|*/config.ini|*.ini|*.cfg|*/settings.lua|config/*|*/config.json|config.json|settings.json|*/settings.json|mods/mods.txt) ;;
          *)
            if [[ $src != "$path" && ! -f "$path.mgr-bak" ]]; then
                echo 'LOCAL_CHANGE'
                exit 3
            fi
            [[ -f "$path.mgr-bak" ]] || continue ;;
        esac
        [[ -f "$dest" && ! -L "$src" ]] || { echo 'CONFIG_CHANGE'; exit 3; }
        if [[ -f "$path.mgr-bak" ]]; then src=$path; fi
        cp -- "$src" "$dest"
        if [[ -f "$path.mgr-bak" ]]; then cp -- "$path.mgr-bak" "$dest.mgr-bak"; fi
    done < <(find "$old" -type f \( -iname '*.lua' -o -iname '*.ini' -o -iname '*.cfg' -o -iname '*.json' -o -iname '*.jsonc' -o -iname '*.txt' -o -iname '*.yaml' -o -iname '*.yml' \) ! -iname Info.json ! -name .workshop.json -print0)
    ;;
  discard)
    [[ ! -e "$work/ready" ]]
    rm -rf -- "$work/new"
    ;;
  apply)
    # Run with the game stopped. Fail before modifying anything on missing/invalid saves.
    [[ ! -e .mods_safe_mode && ! -e .mods_safe_hold && ! -e "$work/ready" ]]
    guid=$(sed -nE 's/^DedicatedServerName=([[:xdigit:]]{32})[[:space:]]*$/\1/p' Pal/Saved/Config/WindowsServer/GameUserSettings.ini)
    [[ $guid =~ ^[a-fA-F0-9]{32}$ && -s Pal/Saved/SaveGames/0/$guid/Level.sav && -s Pal/Saved/SaveGames/0/$guid/LevelMeta.sav ]]
    mkdir -p backups "$work/original"
    umask 077
    tar -czf "$work/world.tgz" -C Pal/Saved/SaveGames/0 "$guid"
    gzip -t "$work/world.tgz"
    mv "$work/world.tgz" "backups/BeforeMods-$(date -u +%Y%m%d-%H%M%SZ)-$(basename "$work").tar.gz"
    for path in "${paths[@]}"; do
        if [[ -e $path ]]; then cp -a --reflink=auto --parents "$path" "$work/original/"; fi
    done
    mkdir "$work/previous"
    touch "$work/ready"
    for id in "$@"; do
        [[ $id =~ ^[0-9]+$ && -f "$work/new/$id/Info.json" ]]
        mv "$mods/Workshop/$id" "$work/previous/$id"
        mv "$work/new/$id" "$mods/Workshop/$id"
    done
    ;;
  rollback)
    [[ -e "$work/ready" ]] || exit 0
    # Keep the failed run for diagnosis. Do not roll back player progress.
    for path in "${paths[@]}" .mods_safe_mode .mods_safe_hold; do
        mkdir -p "$work/failed/$(dirname "$path")"
        if [[ -e $path ]]; then mv "$path" "$work/failed/$path"; fi
        if [[ -e "$work/original/$path" ]]; then
            cp -a --reflink=auto "$work/original/$path" "$path"
        fi
    done
    mv "$work/ready" "$work/reverted"
    ;;
  finish)
    mv "$work/ready" "$work/complete"
    rm -rf -- "$work/previous"
    # Retain the latest three completed automatic mod snapshots.
    while read -r _ snapshot; do
        dir=$(dirname "$snapshot")
        if [[ $dir =~ ^\.manager-updates/[a-f0-9-]{36}$ ]]; then rm -rf -- "$dir"; fi
    done < <(find "$root" -mindepth 2 -maxdepth 2 -type f -name complete -printf '%T@ %p\n' | sort -rn | tail -n +4)
    ;;
  *) exit 2 ;;
esac
