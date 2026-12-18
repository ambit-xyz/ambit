#!/usr/bin/env python3
"""Expected compile() output of packages/solana for every valid Solana mandate fixture.

An independent reference for the compiler and the instruction encoding: Python standard library
only, no code shared with the package. The tests compare the TypeScript code against the file this
writes, so a bug in it cannot also end up in the expected values.

    python3 scripts/solana-compile-vectors.py           # writes compile-vectors.json
    python3 scripts/solana-compile-vectors.py --check   # fails if the committed file differs

The file is in tests/fixtures/solana/. Run it after adding or changing a file in
tests/fixtures/solana/mandates/valid/.
"""

import hashlib
import json
import struct
import sys
from datetime import datetime
from decimal import Decimal
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FIXTURES = ROOT / "tests/fixtures/solana"
OUT = FIXTURES / "compile-vectors.json"

ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"
PERIOD_SECONDS = {"1h": 3600, "1d": 86400, "7d": 7 * 86400, "30d": 30 * 86400}

SYSTEM_PROGRAM = "11111111111111111111111111111111"
INSTRUCTIONS_SYSVAR = "Sysvar1nstructions1111111111111111111111111"
PROGRAM_ID = "BN1PfPaKTbo9KcgoGcEE4qYQie94iP15fCGBXSPKB8gK"
MAINNET = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp"
DEVNET = "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1"


def b58encode(data: bytes) -> str:
    value = int.from_bytes(data, "big")
    out = ""
    while value:
        value, digit = divmod(value, 58)
        out = ALPHABET[digit] + out
    return "1" * (len(data) - len(data.lstrip(b"\0"))) + out


def b58decode(text: str) -> bytes:
    value = 0
    for char in text:
        value = value * 58 + ALPHABET.index(char)
    zeros = len(text) - len(text.lstrip("1"))
    return b"\0" * zeros + value.to_bytes((value.bit_length() + 7) // 8, "big")


def pubkey(address: str) -> bytes:
    raw = b58decode(address)
    assert len(raw) == 32, address
    return raw


def test_address(n: int) -> str:
    return b58encode(bytes([n]) * 32)


P = 2**255 - 19
D = -121665 * pow(121666, -1, P) % P


def on_curve(point: bytes) -> bool:
    """Whether 32 bytes are a compressed ed25519 point. A program address must not be one."""
    y = int.from_bytes(point, "little") & (2**255 - 1)
    if y >= P:
        return False
    x2 = (y * y - 1) * pow(D * y * y + 1, -1, P) % P
    return x2 == 0 or pow(x2, (P - 1) // 2, P) == 1


def program_address(seeds: list[bytes], program_id: str) -> str:
    for bump in range(255, -1, -1):
        digest = hashlib.sha256(
            b"".join(seeds) + bytes([bump]) + pubkey(program_id) + b"ProgramDerivedAddress"
        ).digest()
        if not on_curve(digest):
            return b58encode(digest)
    raise AssertionError("no program address")


def rule_address(account: str, rule_id: int) -> str:
    return program_address([b"rule", pubkey(account), struct.pack("<I", rule_id)], PROGRAM_ID)


def base_units(amount: str, decimals: int) -> int:
    value = Decimal(amount) * 10**decimals
    assert value == value.to_integral_value(), amount
    return int(value)


def unix_seconds(value: str) -> int:
    return int(datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp())


def mandate_hash(mandate: dict) -> bytes:
    # Same as RFC 8785 for mandates, which hold only objects, arrays and strings with ASCII keys.
    canonical = json.dumps(mandate, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(canonical.encode()).digest()


# Fixed context. The owner is a test value. The account's next rule ID is 1: a new account has
# only its owner rule, with ID 0.
COMMON = {"now": "2026-11-20T00:00:00Z", "programId": PROGRAM_ID, "ruleId": 1, "owner": test_address(9)}
CONTEXT = {
    DEVNET: {
        **COMMON,
        "network": DEVNET,
        "assets": [
            {"symbol": "USDC", "contract": "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU", "decimals": 6}
        ],
    },
    MAINNET: {
        **COMMON,
        "network": MAINNET,
        "assets": [
            {
                "symbol": "USDC",
                "contract": "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
                "decimals": 6,
                "pilotCap": "100",
            }
        ],
    },
}


def meta(address: str, signer: bool = False, writable: bool = False) -> dict:
    return {"address": address, "signer": signer, "writable": writable}


def compile_vector(mandate: dict) -> dict:
    ctx = CONTEXT[mandate["network"]]
    [asset] = [a for a in ctx["assets"] if a["symbol"] == mandate["asset"]["symbol"]]
    digest = mandate_hash(mandate)
    limits = mandate["limits"]
    account = mandate["account"]
    agent = mandate["agent"]["signer"]["publicKey"]
    name = mandate["id"].encode().ljust(32, b"\0")
    valid_until = unix_seconds(mandate["validUntil"])
    max_per_payment = base_units(limits["maxPerPayment"], asset["decimals"])
    limit = base_units(limits["maxPerPeriod"], asset["decimals"])
    period = PERIOD_SECONDS[limits["period"]]
    rule = rule_address(account, ctx["ruleId"])

    data = hashlib.sha256(b"global:add_context_rule").digest()[:8]
    data += b"\x01" + pubkey(mandate["asset"]["contract"])  # RuleContext::Token
    data += name
    data += b"\x01" + struct.pack("<q", valid_until)  # Some(valid_until)
    data += struct.pack("<I", 1) + b"\x00" + pubkey(agent)  # [RuleSigner::Ed25519]
    data += struct.pack("<I", 2)
    data += b"\x00" + digest + struct.pack("<Q", max_per_payment)  # PolicyConfig::Payees
    data += struct.pack("<I", len(mandate["payees"])) + b"".join(map(pubkey, mandate["payees"]))
    data += b"\x01" + struct.pack("<QI", limit, period)  # PolicyConfig::SpendingLimit
    data += b"\x00"  # no passkey assertion

    return {
        "network": mandate["network"],
        "account": account,
        "ruleId": ctx["ruleId"],
        "rule": rule,
        "mandateHash": digest.hex(),
        "args": {
            "context": {"kind": "token", "mint": mandate["asset"]["contract"]},
            "name": name.hex(),
            "validUntil": valid_until,
            "signers": [{"kind": "ed25519", "publicKey": agent}],
            "policies": [
                {
                    "kind": "payees",
                    "mandateHash": digest.hex(),
                    "maxPerPayment": str(max_per_payment),
                    "payees": mandate["payees"],
                },
                {"kind": "spendingLimit", "limit": str(limit), "periodSeconds": period},
            ],
        },
        "instruction": {
            "programId": PROGRAM_ID,
            "accounts": [
                meta(ctx["owner"], signer=True, writable=True),  # payer
                meta(ctx["owner"], signer=True),  # authority
                meta(account, writable=True),
                meta(rule_address(account, 0), writable=True),  # the owner rule
                meta(rule, writable=True),
                meta(SYSTEM_PROGRAM),
                meta(INSTRUCTIONS_SYSVAR),  # read for a passkey approval only
            ],
            "data": data.hex(),
        },
    }


def build() -> str:
    vectors = []
    for path in sorted((FIXTURES / "mandates/valid").glob("*.json")):
        mandate = json.loads(path.read_text(encoding="utf-8"))
        vectors.append({"fixture": f"valid/{path.name}", "compiled": compile_vector(mandate)})
    out = {
        "_comment": "Expected compile() output for each valid Solana fixture, written by "
        "scripts/solana-compile-vectors.py. Bytes are hex, amounts in base units are decimal "
        "strings. The owner is a test value.",
        "context": CONTEXT,
        "vectors": vectors,
    }
    return json.dumps(out, indent=2, ensure_ascii=False) + "\n"


def main() -> int:
    text = build()
    if "--check" in sys.argv[1:]:
        current = OUT.read_text(encoding="utf-8") if OUT.exists() else "null"
        # The committed file is formatted by Biome, so compare data, not text.
        if json.loads(current) != json.loads(text):
            print(f"{OUT.relative_to(ROOT)} is out of date. Run scripts/solana-compile-vectors.py.")
            return 1
        print(f"vectors are up to date ({len(json.loads(text)['vectors'])} fixtures).")
        return 0
    OUT.write_text(text, encoding="utf-8")
    print(f"wrote {OUT.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
