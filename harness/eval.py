"""Score a complete, preallocated two-arm generation experiment."""
import itertools
import json
import sys
from pathlib import Path


def score(manifest, rows):
    shots, takes = manifest["shots"], manifest["takes"]
    if not shots or len(set(shots)) != len(shots) or type(takes) is not int or takes < 1:
        raise ValueError("invalid manifest")
    slots = set(itertools.product(shots, ("A", "B"), range(1, takes + 1)))
    results = {}
    for row in rows:
        key = row["shot"], row["arm"], row["take"]
        if type(row["take"]) is not int or key not in slots or key in results:
            raise ValueError(f"unexpected or duplicate slot: {key}")
        if row["result"] not in ("hit", "miss", "error"):
            raise ValueError(f"invalid result: {key}")
        results[key] = row["result"]
    if slots - results.keys():
        raise ValueError(f"incomplete experiment: missing {sorted(slots - results.keys())}")
    first = {}
    for arm in ("A", "B"):
        values = [v for (_, group, _), v in results.items() if group == arm]
        first[arm] = sum(results[s, arm, 1] == "hit" for s in shots)
        covered = sum(any(results[s, arm, i] == "hit" for i in range(1, takes + 1)) for s in shots)
        print(f"{arm}: first {first[arm]}/{len(shots)}, all {values.count('hit')}/{len(values)}, "
              f"coverage {covered}/{len(shots)}, service errors {values.count('error')}")
    print(f"First-attempt difference B-A: {(first['B'] - first['A']) * 100 / len(shots):+.1f} pp")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit("Usage: python eval.py experiment.json reviews.jsonl")
    manifest = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8-sig"))
    lines = Path(sys.argv[2]).read_text(encoding="utf-8-sig").splitlines()
    score(manifest, [json.loads(line) for line in lines if line.strip()])
