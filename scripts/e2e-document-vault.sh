#!/usr/bin/env bash
# Shared filesystem document vault for the emulator lawyer journey.
# Memory is private to one process, so a vault in the Next server is invisible
# to the Functions emulator. fs and memory stay forbidden on a deploy
# (documentObjectDeployedProduction). The key is generated here and is not printed.
if [[ "${SIKANDER_DOCUMENT_OBJECT_BACKEND:-}" != "fs" || -z "${SIKANDER_DOCUMENT_OBJECT_ROOT:-}" || -z "${SIKANDER_DOCUMENT_OBJECT_ENCRYPTION_KEY:-}" ]]; then
  export SIKANDER_DOCUMENT_OBJECT_BACKEND=fs
  if [[ -z "${SIKANDER_DOCUMENT_OBJECT_ROOT:-}" ]]; then
    SIKANDER_DOCUMENT_OBJECT_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/sikander-document-objects.XXXXXX")"
    export SIKANDER_DOCUMENT_OBJECT_ROOT
  fi
  if [[ -z "${SIKANDER_DOCUMENT_OBJECT_ENCRYPTION_KEY:-}" ]]; then
    SIKANDER_DOCUMENT_OBJECT_ENCRYPTION_KEY="$(openssl rand -hex 32)"
    if [[ "${SIKANDER_DOCUMENT_OBJECT_ENCRYPTION_KEY}" =~ ^(..)\1{31}$ ]]; then
      SIKANDER_DOCUMENT_OBJECT_ENCRYPTION_KEY="$(openssl rand -hex 32)"
    fi
    export SIKANDER_DOCUMENT_OBJECT_ENCRYPTION_KEY
  fi
fi
mkdir -p "${SIKANDER_DOCUMENT_OBJECT_ROOT}"
