#!/usr/bin/env python3
"""Expected hash and compile() output for every valid mandate fixture.

An independent reference for the TypeScript hash in packages/mandate and compiler in
packages/stellar: Python standard library only, no code shared with them, written from the rules in its README. The tests compare
the TypeScript code against the files this writes, so a bug in it cannot also end up in the
expected values.

    python3 scripts/compile-vectors.py           # writes hash-vectors.json and compile-vectors.json
    python3 scripts/compile-vectors.py --check   # fails if a committed file differs

Both files are in tests/fixtures/mandates/.

Run it after adding or changing a file in tests/fixtures/mandates/valid/.
"""

import base64
import hashlib
import json
import sys
from datetime import datetime
from decimal import Decimal
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FIXTURES = ROOT / "tests/fixtures/mandates"
COMPILE_OUT = FIXTURES / "compile-vectors.json"
HASH_OUT = FIXTURES / "hash-vectors.json"

VERSION_ACCOUNT = 6 << 3  # "G"
VERSION_CONTRACT = 2 << 3  # "C"
LEDGER_SECONDS = 5
PERIOD_SECONDS = {"1h": 3600, "1d": 86400, "7d": 7 * 86400, "30d": 30 * 86400}

# Fixed context. The verifier and policy addresses are test values (32 bytes of 1, 2 and 3), not
# deployments. The stellar:pubnet USDC contract is a test value too.
NOW = "2026-11-20T00:00:00Z"
CURRENT_LEDGER = 1_000_000


def crc16(data: bytes) -> int:
    """CRC16-XModem, the StrKey checksum."""
    crc = 0
    for byte in data:
        crc ^= byte << 8
        for _ in range(8):
            crc = ((crc << 1) ^ 0x1021) & 0xFFFF if crc & 0x8000 else (crc << 1) & 0xFFFF
    return crc


def strkey_encode(version: int, payload: bytes) -> str:
    body = bytes([version]) + payload
    checksum = crc16(body)
    return base64.b32encode(body + bytes([checksum & 0xFF, checksum >> 8])).decode().rstrip("=")


def strkey_decode(address: str, version: int) -> bytes:
    raw = base64.b32decode(address + "=" * (-len(address) % 8))
    assert len(raw) == 35 and raw[0] == version, address
    assert crc16(raw[:33]) == raw[33] | (raw[34] << 8), address
    return raw[1:33]


def test_contract(n: int) -> str:
    return strkey_encode(VERSION_CONTRACT, bytes([n]) * 32)


def base_units(amount: str, decimals: int) -> str:
    value = Decimal(amount) * 10**decimals
    assert value == value.to_integral_value(), amount
    return str(int(value))


def parse_time(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def mandate_hash(mandate: dict) -> str:
    # Same as RFC 8785 for mandates, which hold only objects, arrays and strings with ASCII keys.
    canonical = json.dumps(mandate, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(canonical.encode()).hexdigest()


COMMON = {
    "now": NOW,
    "currentLedger": CURRENT_LEDGER,
    "ed25519Verifier": test_contract(1),
    "ambitPolicy": test_contract(2),
    "spendingLimit": test_contract(3),
}
CONTEXT = {
    "stellar:testnet": {
        **COMMON,
        "network": "stellar:testnet",
        "assets": [
            {"symbol": "USDC", "contract": "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA", "decimals": 7}
        ],
    },
    "stellar:pubnet": {
        **COMMON,
        "network": "stellar:pubnet",
        "assets": [
            {
                "symbol": "USDC",
                "contract": "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75",
                "decimals": 7,
                "pilotCap": "100",
            }
        ],
    },
}


def compile_vector(mandate: dict) -> dict:
    ctx = CONTEXT[mandate["network"]]
    [asset] = [a for a in ctx["assets"] if a["symbol"] == mandate["asset"]["symbol"]]
    digest = mandate_hash(mandate)
    seconds = (parse_time(mandate["validUntil"]) - parse_time(NOW)).total_seconds()
    assert seconds == int(seconds), "fixtures use whole seconds"
    ledgers = -(-int(seconds) // LEDGER_SECONDS)  # ceil
    limits = mandate["limits"]
    return {
        "network": mandate["network"],
        "account": mandate["account"],
        "mandateHash": digest,
        "rule": {
            "contextType": {"type": "CallContract", "contract": mandate["asset"]["contract"]},
            "name": "ambit:" + digest[:8],
            "validUntil": CURRENT_LEDGER + ledgers,
            "signers": [
                {
                    "type": "External",
                    "verifier": ctx["ed25519Verifier"],
                    "publicKey": strkey_decode(
                        mandate["agent"]["signer"]["publicKey"], VERSION_ACCOUNT
                    ).hex(),
                }
            ],
            "policies": [ctx["ambitPolicy"]],
        },
        "ambitPolicyParams": {
            "mandateHash": digest,
            "maxPerPayment": base_units(limits["maxPerPayment"], asset["decimals"]),
            "payees": mandate["payees"],
        },
        "spendingLimitPolicy": ctx["spendingLimit"],
        "spendingLimitParams": {
            "spendingLimit": base_units(limits["maxPerPeriod"], asset["decimals"]),
            "periodLedgers": PERIOD_SECONDS[limits["period"]] // LEDGER_SECONDS,
        },
    }


def build() -> dict[Path, str]:
    hashes = []
    vectors = []
    for path in sorted((FIXTURES / "valid").glob("*.json")):
        name = f"valid/{path.name}"
        mandate = json.loads(path.read_text(encoding="utf-8"))
        hashes.append({"fixture": name, "sha256": mandate_hash(mandate)})
        vectors.append({"fixture": name, "compiled": compile_vector(mandate)})
    compiled = {
        "_comment": "Expected compile() output for each valid fixture, written by "
        "scripts/compile-vectors.py. Bytes are hex, amounts in base units are decimal strings. The "
        "verifier and policy addresses are test values, not deployments.",
        "context": CONTEXT,
        "vectors": vectors,
    }
    dump = lambda value: json.dumps(value, indent=2, ensure_ascii=False) + "\n"
    return {HASH_OUT: dump(hashes), COMPILE_OUT: dump(compiled)}


def main() -> int:
    files = build()
    if "--check" in sys.argv[1:]:
        stale = []
        for path, text in files.items():
            current = path.read_text(encoding="utf-8") if path.exists() else "null"
            # The committed files are formatted by Biome, so compare data, not text.
            if json.loads(current) != json.loads(text):
                stale.append(path)
        for path in stale:
            print(f"{path.relative_to(ROOT)} is out of date. Run scripts/compile-vectors.py.")
        if not stale:
            print(f"vectors are up to date ({len(json.loads(files[HASH_OUT]))} fixtures).")
        return 1 if stale else 0
    for path, text in files.items():
        path.write_text(text, encoding="utf-8")
        print(f"wrote {path.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
