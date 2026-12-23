"""Score a VidFlow export using independent review evidence and trace timing."""

import argparse
import json
from pathlib import Path


WEIGHTS = {"meaning": .30, "coverage": .20, "naturalness": .20, "mechanics": .10, "consistency": .10}


def evaluate(trace, ratings):
    by_id = {row["id"]: row for row in ratings}
    if len(by_id) != len(ratings):
        raise ValueError("Mỗi đoạn được chấm chỉ xuất hiện một lần.")
    rows = []
    end = offset = 0
    for row in trace["rows"]:
        start, stop = row["speechStart"], row["speechEnd"]
        drift = abs(start - (row["start"] + offset))
        actual_end = (trace.get("outputCheck") or {}).get("audioSeconds")
        limit = trace["outputDuration"] if actual_end is None else actual_end
        timing = 100 if start >= end - .05 and stop > start and stop <= limit + .05 and drift <= .05 else 0
        end = stop
        offset += row.get("holdSeconds", 0)
        rating = by_id.pop(row["id"], None)
        score = None
        status = "needs_evidence"
        if rating:
            evidence = rating.get("evidence")
            marks = [rating.get(field) for field in WEIGHTS]
            if (not isinstance(evidence, str) or not evidence.strip() or
                    any(type(value) not in (int, float) or not 0 <= value <= 100 for value in marks)):
                raise ValueError(f"Đoạn {row['id']} cần chứng cứ và đủ 5 điểm trong khoảng 0–100.")
            score = round(sum(rating[field] * weight for field, weight in WEIGHTS.items()) + .10 * timing, 2)
            if rating.get("critical") or score < 75:
                status = "recheck"
            elif score < 90 or timing == 0:
                status = "revise"
            else:
                status = "accepted"
        rows.append({"id": row["id"], "timing": timing, "startDriftSeconds": round(drift, 4),
                     "score": score, "status": status})
    if by_id:
        raise ValueError("Bản đánh giá có ID không tồn tại trong tệp đối chiếu.")
    scored = [row["score"] for row in rows if row["score"] is not None]
    return {"scoredRows": len(scored), "totalRows": len(rows),
            "sampleMean": round(sum(scored) / len(scored), 2) if scored else None, "rows": rows}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("trace", type=Path)
    parser.add_argument("--ratings", type=Path, help="JSON with an items array of independent review ratings.")
    args = parser.parse_args()
    trace = json.loads(args.trace.read_text(encoding="utf-8-sig"))
    ratings = json.loads(args.ratings.read_text(encoding="utf-8-sig"))["items"] if args.ratings else []
    print(json.dumps(evaluate(trace, ratings), ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
