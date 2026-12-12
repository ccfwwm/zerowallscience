"""Summarize a saved CellGemma result and export aligned CSV and PNG files."""

import argparse
import csv
import json
from math import isfinite
from pathlib import Path
from statistics import median
from tempfile import TemporaryDirectory


def analyze(result, target):
    stage_two = result["stage_2"]
    genes = stage_two["genes"]
    expression = stage_two["predicted_expression"]
    changes = stage_two["predicted_lfc"]
    if not all(isinstance(values, list) for values in (genes, expression, changes)):
        raise ValueError("stage_2 genes, predicted_expression and predicted_lfc must be arrays")
    if not genes or len(genes) != len(expression) or len(genes) != len(changes):
        raise ValueError("stage_2 arrays must be non-empty and have matching lengths")
    if any(not isinstance(gene, str) or not gene.strip() for gene in genes):
        raise ValueError("stage_2 genes must be non-empty strings")
    for field, values in (("predicted_expression", expression), ("predicted_lfc", changes)):
        if any(type(value) not in (int, float) or not isfinite(value) for value in values):
            raise ValueError(f"stage_2 {field} must contain only finite numbers")

    rows = [dict(gene=gene, predicted_expression=value, predicted_lfc=change)
            for gene, value, change in zip(genes, expression, changes, strict=True)]
    positive = sorted((row for row in rows if row["predicted_lfc"] > 0),
                      key=lambda row: (-row["predicted_lfc"], row["gene"]))
    negative = sorted((row for row in rows if row["predicted_lfc"] < 0),
                      key=lambda row: (row["predicted_lfc"], row["gene"]))
    stage_one = result.get("stage_1") or {}
    up = stage_one.get("up", [])
    down = stage_one.get("down", [])
    inputs = result.get("zerowall_input") or {}
    target = target or (inputs.get("gene") if inputs.get("mode") == "knockdown" else None)
    target_up = target in up if "up" in stage_one else None
    target_down = target in down if "down" in stage_one else None
    baseline_only = not (target_up or target_down) if target_up is not None and target_down is not None else None
    target_rows = [
        {**row, "control_expression_derived": row["predicted_expression"] - row["predicted_lfc"],
         "baseline_only": baseline_only}
        for row in rows if target and row["gene"].upper() == target
    ]
    directions = {
        "positive": len(positive), "negative": len(negative),
        "zero": len(rows) - len(positive) - len(negative),
    }
    return rows, {
        "dataset": result.get("dataset"),
        "catalog_version": result.get("catalog_version"),
        "assay": result.get("assay"),
        "reference": result.get("reference"),
        "reported_input": inputs or None,
        "timing": result.get("timing"),
        "gene_count": len(rows),
        "stage_1": {"up_count": len(up), "down_count": len(down), "up_unique": len(set(up)),
                    "down_unique": len(set(down)), "both_directions": len(set(up) & set(down))} if stage_one else None,
        "stage_2": {**directions, "lfc_median": median(changes), "lfc_min": min(changes),
                    "lfc_max": max(changes), "top_positive": positive[:15], "top_negative": negative[:15]},
        "target": {"gene": target, "stage_1_up": target_up, "stage_1_down": target_down,
                   "stage_2_matches": target_rows} if target else None,
    }


def export_charts(rows, statistics, directory):
    import matplotlib

    matplotlib.use("Agg")
    from matplotlib import pyplot as plt

    files = {}
    with TemporaryDirectory(dir=directory) as staging:
        distribution, axes = plt.subplots(figsize=(8, 4.6), layout="constrained")
        try:
            axes.hist([row["predicted_lfc"] for row in rows], bins=50, color="#316887")
            axes.axvline(0, color="#293444", linewidth=1)
            axes.set(title="Distribution of predicted LFC", xlabel="Predicted LFC vs. control", ylabel="Genes per bin")
            file = Path(staging) / "lfc-distribution.png"
            distribution.savefig(file, dpi=160)
            files["distribution"] = file.replace(directory / file.name)
        finally:
            plt.close(distribution)

        ranking, panels = plt.subplots(1, 2, figsize=(11, 5.8), layout="constrained", sharex=True)
        try:
            for axes, direction, color in zip(panels, ("negative", "positive"), ("#316887", "#ae5135"), strict=True):
                top = statistics[f"top_{direction}"]
                axes.set(title=f"{direction.capitalize()} LFC", xlabel="Predicted LFC vs. control")
                if top:
                    positions = range(len(top))
                    axes.barh(positions, [row["predicted_lfc"] for row in top], color=color)
                    axes.set_yticks(positions, [row["gene"] for row in top])
                    axes.invert_yaxis()
                    axes.axvline(0, color="#293444", linewidth=1)
                else:
                    axes.text(0.5, 0.5, "No genes in this direction", ha="center", transform=axes.transAxes)
                    axes.set_yticks([])
            ranking.suptitle("Largest predicted changes by direction")
            file = Path(staging) / "lfc-ranking.png"
            ranking.savefig(file, dpi=160)
            files["ranking"] = file.replace(directory / file.name)
        finally:
            plt.close(ranking)
    return files


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("result", type=Path, help="Path to the original CellGemma JSON")
    parser.add_argument("--output-dir", type=Path)
    parser.add_argument("--target", help="Requested gene symbol for a result check")
    args = parser.parse_args()
    source = args.result.resolve(strict=True)
    target = args.target.strip().upper() if args.target else None
    rows, summary = analyze(json.loads(source.read_text(encoding="utf-8-sig")), target)
    output = (args.output_dir or source.with_name(source.stem + "-analysis")).resolve()
    output.mkdir(parents=True, exist_ok=True)
    csv_path = output / "stage-2.csv"
    summary_path = output / "summary.json"
    if source in (csv_path, summary_path):
        parser.error("output paths must differ from the original result")
    with TemporaryDirectory(dir=output) as staging:
        file = Path(staging) / csv_path.name
        with file.open("w", encoding="utf-8-sig", newline="") as handle:
            writer = csv.DictWriter(handle, fieldnames=("gene", "predicted_expression", "predicted_lfc"))
            writer.writeheader()
            writer.writerows(rows)
        file.replace(csv_path)

    files = {"raw": str(source), "csv": str(csv_path), "summary": str(summary_path)}
    try:
        files.update({key: str(path) for key, path in export_charts(rows, summary["stage_2"], output).items()})
    except Exception as error:
        summary["chart_error"] = f"{type(error).__name__}: {error}"
    summary["files"] = files
    with TemporaryDirectory(dir=output) as staging:
        file = Path(staging) / summary_path.name
        file.write_text(json.dumps(summary, ensure_ascii=False, indent=2, allow_nan=False) + "\n", encoding="utf-8")
        file.replace(summary_path)

    # Keep output short enough for the host tool to return it directly.
    statistics = {key: value for key, value in summary["stage_2"].items() if not key.startswith("top_")}
    print(json.dumps({**summary, "stage_2": statistics}, ensure_ascii=False, allow_nan=False))


if __name__ == "__main__":
    main()
