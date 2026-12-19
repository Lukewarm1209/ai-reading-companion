#!/usr/bin/env python3
"""Backward-compatible entry point forwarding directly to the unified modular server.py."""

from __future__ import annotations

from server import main

if __name__ == "__main__":
    main()
