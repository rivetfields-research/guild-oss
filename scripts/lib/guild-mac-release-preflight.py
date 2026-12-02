#!/usr/bin/env python3
"""Validate opt-in Guild distribution settings without accessing credentials or services."""

import argparse
import base64
import os
from pathlib import Path
import plistlib
import posixpath
import re
import sys
from urllib.parse import unquote, urlsplit

UPSTREAM_KEY = base64.b64decode("AGCY8w5vHirVfGGDGc8Szc5iuOqupZSh9pMj/Qs67XI=")


def required(name):
    value = os.environ.get(name, "")
    if not value or value != value.strip():
        raise ValueError(f"{name} must be explicitly set without surrounding whitespace.")
    return value


def public_key(value):
    try:
        decoded = base64.b64decode(value, validate=True)
    except ValueError as error:
        raise ValueError("SPARKLE_PUBLIC_ED_KEY must be a base64-encoded 32-byte Ed25519 public key.") from error
    if len(decoded) != 32:
        raise ValueError("SPARKLE_PUBLIC_ED_KEY must encode exactly 32 bytes.")
    if decoded == UPSTREAM_KEY:
        raise ValueError("SPARKLE_PUBLIC_ED_KEY must not reuse the upstream OpenClaw key.")
    return decoded


def distribution_url(value, name):
    url = urlsplit(value)
    if url.scheme != "https" or not url.hostname or url.username or url.password or url.fragment:
        raise ValueError(f"{name} must be an explicit HTTPS URL without user information or a fragment.")
    # Parse the port as well, so malformed authorities fail before any packaging work.
    _ = url.port
    host = url.hostname.lower().rstrip(".")
    path = posixpath.normpath(unquote(url.path)).lower().strip("/").split("/")
    if host == "api.github.com" and path[:1] == ["repos"]:
        path = path[1:]
    if host in ("raw.githubusercontent.com", "raw.github.com", "github.com", "www.github.com", "api.github.com") and path[:2] == ["openclaw", "openclaw"]:
        raise ValueError(f"{name} must not use the upstream OpenClaw repository.")
    if name == "SPARKLE_DOWNLOAD_URL_PREFIX" and (not value.endswith("/") or url.query):
        raise ValueError("SPARKLE_DOWNLOAD_URL_PREFIX must end with / and have no query.")
    return value


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--app", type=Path, help="Also verify a staged or retained app's public updater metadata.")
    parser.add_argument("--appcast-feed-url", help="Check the actual make_appcast.sh feed argument.")
    args = parser.parse_args()
    if os.environ.get("GUILD_MAC_RELEASE") != "1":
        raise ValueError("GUILD_MAC_RELEASE must be explicitly set to 1.")
    if required("BUILD_CONFIG") != "release":
        raise ValueError("BUILD_CONFIG must be release for a Guild distribution.")
    bundle_id = required("BUNDLE_ID")
    if not re.fullmatch(r"[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+", bundle_id) or bundle_id.endswith(".debug"):
        raise ValueError("BUNDLE_ID must be the explicitly approved non-debug bundle identifier.")
    team = required("EXPECTED_DEVELOPER_TEAM_ID")
    if not re.fullmatch(r"[A-Z0-9]{10}", team):
        raise ValueError("EXPECTED_DEVELOPER_TEAM_ID must be a 10-character Apple team identifier.")
    identity = required("SIGN_IDENTITY")
    named_identity = re.fullmatch(r"Developer ID Application: .+ \(([A-Z0-9]{10})\)", identity)
    if not re.fullmatch(r"[A-Fa-f0-9]{40}", identity) and not (named_identity and named_identity[1] == team):
        raise ValueError("SIGN_IDENTITY must explicitly select a Developer ID Application for the expected team, or a certificate SHA-1 selector.")
    for name in ("ALLOW_ADHOC_SIGNING", "SKIP_NOTARIZE", "SKIP_TEAM_ID_CHECK", "DISABLE_LIBRARY_VALIDATION", "OPENCLAW_MAC_CLOUD_WORKER_HOST"):
        if os.environ.get(name, "0") not in ("", "0"):
            raise ValueError(f"{name} is not allowed for a Guild distribution.")
    if os.environ.get("OPENCLAW_MAC_SIGNING_VARIANT", "standard") != "standard":
        raise ValueError("Guild distribution requires the standard app signing variant.")
    if os.environ.get("CODESIGN_TIMESTAMP", "auto") not in ("auto", "1", "on", "yes", "true"):
        raise ValueError("CODESIGN_TIMESTAMP must retain trusted release timestamps.")
    feed = distribution_url(required("SPARKLE_FEED_URL"), "SPARKLE_FEED_URL")
    key = public_key(required("SPARKLE_PUBLIC_ED_KEY"))
    distribution_url(required("SPARKLE_DOWNLOAD_URL_PREFIX"), "SPARKLE_DOWNLOAD_URL_PREFIX")
    if args.appcast_feed_url is not None and args.appcast_feed_url != feed:
        raise ValueError("The appcast feed argument must match SPARKLE_FEED_URL.")
    if args.app is not None:
        with (args.app / "Contents" / "Info.plist").open("rb") as stream:
            metadata = plistlib.load(stream)
        if not isinstance(metadata, dict):
            raise ValueError("The app Info.plist must contain a metadata dictionary.")
        if metadata.get("CFBundleIdentifier") != bundle_id:
            raise ValueError("The app bundle identifier does not match BUNDLE_ID.")
        if metadata.get("SUFeedURL") != feed:
            raise ValueError("The app updater feed does not match SPARKLE_FEED_URL.")
        if public_key(metadata.get("SUPublicEDKey", "")) != key:
            raise ValueError("The app updater key does not match SPARKLE_PUBLIC_ED_KEY.")
    print("Guild macOS release settings validated offline; signing authority and endpoint ownership remain unverified.")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, TypeError, plistlib.InvalidFileException) as error:
        print(f"Guild macOS release preflight: {error}", file=sys.stderr)
        sys.exit(1)
