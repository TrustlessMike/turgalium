"""Check every locked copy, including nested npm packages and host-only Rust crates."""

import json
from pathlib import Path
import re
import tomllib
import unittest

ROOT = Path(__file__).resolve().parents[1]

# GitHub advisory intervals, inclusive lower bound and exclusive upper bound.
# Older ws and semver release lines have their own backports.
NPM = {
    "ws": ("GHSA-37g9-w4hg-h9qr", [
        ((0, 0, 0), (5, 2, 8)), ((6, 0, 0), (6, 2, 7)),
        ((7, 0, 0), (7, 5, 14)), ((8, 0, 0), (8, 23, 0)),
    ]),
    "es-toolkit": ("GHSA-mc5p-3gj7-h877", [((1, 26, 0), (1, 53, 1))]),
    "axios": ("GHSA-26pv-57r2-4g6r", [((0, 0, 0), (0, 36, 0)), ((1, 0, 0), (1, 22, 0))]),
    "semver": ("GHSA-rfgr-cjwv-66j6", [
        ((0, 0, 0), (5, 7, 3)), ((6, 0, 0), (6, 3, 2)), ((7, 0, 0), (7, 8, 6)),
    ]),
}
RUST = {
    "rand": ("GHSA-cq8v-f236-94qc", [
        ((0, 7, 0), (0, 8, 6)), ((0, 9, 0), (0, 9, 3)), ((0, 10, 0), (0, 10, 1)),
    ]),
}


class DependencyAlerts(unittest.TestCase):
    def check_copy(self, source, name, version, advisories):
        if name not in advisories:
            return
        advisory, ranges = advisories[name]
        with self.subTest(source=source, package=name, version=version):
            self.assertRegex(version, r"^\d+\.\d+\.\d+$", "Review non-release versions separately")
            current = tuple(map(int, version.split(".")))
            self.assertFalse(any(lo <= current < hi for lo, hi in ranges), advisory)

    def test_wallet_dependencies(self):
        packages = json.loads((ROOT / "package-lock.json").read_text())["packages"]
        self.assertTrue(any(path.startswith("node_modules/") for path in packages))
        for path, fields in packages.items():
            name = fields.get("name", path.rsplit("node_modules/", 1)[-1])
            self.check_copy(path, name, fields.get("version"), NPM)

    def test_program_dependencies(self):
        for program in ("turgalium-intel", "turgalium-vault"):
            path = ROOT / "programs" / program / "Cargo.lock"
            packages = tomllib.loads(path.read_text())["package"]
            self.assertIn(program, {p["name"] for p in packages})
            for package in packages:
                self.check_copy(program, package["name"], package["version"], RUST)


if __name__ == "__main__":
    unittest.main()
