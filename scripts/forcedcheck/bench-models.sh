#!/bin/bash
# The pinned model files of the forced-check bench, sourced by bench.sh (server) and mac-lib.sh (bench-mac.sh and
# run-mac.sh, workhorse) so they can never disagree: each file at a pinned revision, its SHA-256 checked. The sourcing script defines die() and
# FORCED_CHECK_MODELS_DIR (only bench-mac.sh sets it; the default is $FC/models), and
# sha256_ok FILE SUM (0 when the file has that SHA-256), and is the only place that downloads or checks anything.

# fetch_repo REPO REVISION DEST, with "file sha256" lines on stdin: each file at the pinned revision, SHA-256 checked.
fetch_repo() {
    local repo="$1" rev="$2" dest="$3" name sum
    mkdir -p "$dest"
    while read -r name sum; do
        if [[ -f "$dest/$name" ]] && sha256_ok "$dest/$name" "$sum" >/dev/null 2>&1; then continue; fi
        echo "fetching $repo/$name" >&2
        curl --proto '=https' --proto-redir '=https' --tlsv1.2 -fsSL --retry 3 -o "$dest/$name" \
            "https://huggingface.co/$repo/resolve/$rev/$name" || die "download of $repo/$name failed"
        if ! sha256_ok "$dest/$name" "$sum" >&2; then
            rm -f "$dest/$name"
            die "SHA-256 MISMATCH for $repo/$name: refusing to continue"
        fi
    done
}

fetch_lid() {
    fetch_repo speechbrain/lang-id-voxlingua107-ecapa 0253049ae131d6a4be1c4f0d8b0ff483a0f8c8e9 "${FORCED_CHECK_MODELS_DIR:-$FC/models}/voxlingua107" <<EOF
classifier.ckpt a50d9024ff58d317031c9787d4c6c614d454a87a8ef32f9d36338cd3ff57adbc
embedding_model.ckpt ab750d5c06d713477045fa798fab5d33e959dbc0dfe4de510a9a47844c79a19a
hyperparams.yaml 88fec9791a8416a152fb10834327e18d38e5bf7a351e9b714e08cdc4af05de6f
label_encoder.txt 9f566d83c4f19168be4a0bf86c0c7dac7d3264a95105bcbf33a7c32b83ccc17f
normalizer.ckpt c369e01dfa2e0d84c6b116f33c7b94f1fe28c061642086538e93cde3d97c26ef
EOF
}

# fetch_text_lid: fastText's lid.176.ftz (T, the text language ID of forced_check.py: 176 languages, 938 KB, CC BY-SA 3.0),
# pinned by URL and SHA-256 (the file has no revision to pin; the hash is the pin).
fetch_text_lid() {
    local dest="${FORCED_CHECK_MODELS_DIR:-$FC/models}/lid176" sum=8f3472cfe8738a7b6099e8e999c3cbfae0dcd15696aac7d7738a8039db603e83
    mkdir -p "$dest"
    if [[ -f "$dest/lid.176.ftz" ]] && sha256_ok "$dest/lid.176.ftz" "$sum" >/dev/null 2>&1; then return 0; fi
    echo "fetching lid.176.ftz" >&2
    curl --proto '=https' --proto-redir '=https' --tlsv1.2 -fsSL --retry 3 -o "$dest/lid.176.ftz" \
        "https://dl.fbaipublicfiles.com/fasttext/supervised-models/lid.176.ftz" || die "download of lid.176.ftz failed"
    if ! sha256_ok "$dest/lid.176.ftz" "$sum" >&2; then
        rm -f "$dest/lid.176.ftz"
        die "SHA-256 MISMATCH for lid.176.ftz: refusing to continue"
    fi
}

fetch_large_v3() {
    fetch_repo Systran/faster-whisper-large-v3 edaa852ec7e145841d8ffdb056a99866b5f0a478 "${FORCED_CHECK_MODELS_DIR:-$FC/models}/large-v3" <<EOF
config.json a9306624f5ec14270a014b647e5c316b6e03a662c369758d1b90697a7b0655b9
preprocessor_config.json 7ccc62c6f2765af1f3b46c00c9b5894426835a05021c8b9c01eecb6dfb542711
tokenizer.json 6d8cbd7cd0d8d5815e478dac67b85a26bbe77c1f5e0c6d76d1ce2abc0e5f21ca
vocabulary.json c69260f2ab26d659b7c398f9a2b2b48ed0df16c3b47d7326782fd9cba71690c1
model.bin 69f74147e3334731bc3a76048724833325d2ec74642fb52620eda87352e3d4f1
EOF
}

# mobiuslabsgmbh/faster-whisper-large-v3-turbo, the repo faster-whisper itself names for "turbo"; Hugging Face has
# renamed its owner to dropbox-dash, which is the name that resolves without a redirect.
fetch_turbo() {
    fetch_repo dropbox-dash/faster-whisper-large-v3-turbo 0a363e9161cbc7ed1431c9597a8ceaf0c4f78fcf "${FORCED_CHECK_MODELS_DIR:-$FC/models}/turbo" <<EOF
config.json b0253ea6c0d3bea6b1e19e91a02acfd3b53f4467362efcb5a3e6b16c9b3a9b7e
preprocessor_config.json 7ccc62c6f2765af1f3b46c00c9b5894426835a05021c8b9c01eecb6dfb542711
tokenizer.json 297b13372ac43916285644fb9687add3cc62ee2a1adb60da3dc25cc94c1871fd
vocabulary.json c69260f2ab26d659b7c398f9a2b2b48ed0df16c3b47d7326782fd9cba71690c1
model.bin e76620f83d5f5b69efd3d87e3dc180c1bd21df9fbebacfd4335e5e1efcc018da
EOF
}
