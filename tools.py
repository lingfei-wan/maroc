#!/usr/bin/env python3
"""
Zero-dependency deterministic validator and exporter for Schema v2.0.0 travel data.
Self-contained inside the shared repository with no references outside it.

Usage:
  python3 tools.py validate [--blocklist /path/to/blocklist.txt]
  python3 tools.py export-sheet
  python3 tools.py export-kml
"""

from __future__ import annotations

import argparse
import csv
import datetime as dt
import json
import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

REPO_DIR = Path(__file__).resolve().parent
DATA_DIR = REPO_DIR / "data"
EXPORTS_DIR = REPO_DIR / "exports"

WEEKDAY_ZH = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"]
VALID_KINDS = {"cluster", "poi"}
VALID_CATEGORIES = {"sight", "dining", "lodging", "hub"}
CATEGORY_ZH = {"sight": "游览", "dining": "用餐", "lodging": "住宿", "hub": "交通站点"}
VALID_MODES = {"drive", "train", "bus", "ferry", "flight"}
VALID_RISK = {"low", "medium", "high_winter"}
VALID_PRIORITY = {"must", "optional", "backup"}
VALID_ROUTE_STATUS = {"outline", "ready"}

GENERIC_PRIVACY_PATTERNS = [
    (re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}"), "email address"),
    (re.compile(r"\b(confirmation_code|booking_reference|passport_number)\b", re.IGNORECASE), "private booking/ID field"),
]


def load_privacy_patterns(blocklist_path: str | None) -> list[tuple[re.Pattern[str], str]]:
    patterns = list(GENERIC_PRIVACY_PATTERNS)
    if blocklist_path:
        p = Path(blocklist_path)
        if not p.exists():
            raise FileNotFoundError(f"Blocklist file not found: {p}")
        for line in p.read_text(encoding="utf-8").splitlines():
            term = line.strip()
            if not term or term.startswith("#"):
                continue
            patterns.append((re.compile(term, re.IGNORECASE), "custom blocklist term"))
    return patterns


def load_json(path: Path) -> Any:
    with path.open("r", encoding="utf-8") as f:
        return json.load(f)


def fmt_duration(minutes: int) -> str:
    h, m = divmod(int(minutes), 60)
    if h and m:
        return f"{h}h{m:02d}m"
    if h:
        return f"{h}h"
    return f"{m}m"


def parse_time_window(tw: str) -> tuple[int, int] | None:
    m = re.fullmatch(r"(\d{2}):(\d{2})-(\d{2}):(\d{2})", tw.strip())
    if not m:
        return None
    h1, m1, h2, m2 = map(int, m.groups())
    if not (0 <= h1 <= 23 and 0 <= m1 <= 59 and 0 <= h2 <= 23 and 0 <= m2 <= 59):
        return None
    return h1 * 60 + m1, h2 * 60 + m2


def extract_day_lodgings(day: dict[str, Any], places: dict[str, Any]) -> list[str]:
    lodgings: list[str] = []
    for blk in day.get("blocks", []):
        if blk.get("type") != "cluster":
            continue
        for act in blk.get("activities", []):
            pref = act.get("place_ref")
            if pref in places and places[pref].get("category") == "lodging":
                lodgings.append(places[pref]["name_zh"])
    return lodgings


def cmd_validate(blocklist_path: str | None = None) -> int:
    errors: list[str] = []
    warnings: list[str] = []

    manifest_path = DATA_DIR / "manifest.json"
    if not manifest_path.exists():
        print(f"[ERROR] Missing {manifest_path}")
        return 1

    try:
        privacy_patterns = load_privacy_patterns(blocklist_path)
    except FileNotFoundError as exc:
        print(f"[ERROR] {exc}")
        return 1

    manifest = load_json(manifest_path)
    places_data = load_json(REPO_DIR / manifest["data_files"]["places"])
    legs_data = load_json(REPO_DIR / manifest["data_files"]["legs"])
    guide_data = load_json(REPO_DIR / manifest["data_files"]["guide"])

    places: dict[str, dict[str, Any]] = places_data.get("places", {})
    legs: dict[str, dict[str, Any]] = legs_data.get("legs", {})

    # 1. Privacy scan across all JSON files in data/
    for json_file in sorted(DATA_DIR.rglob("*.json")):
        raw = json_file.read_text(encoding="utf-8")
        for pat, label in privacy_patterns:
            if pat.search(raw):
                errors.append(f"[PRIVACY] {json_file.relative_to(REPO_DIR)} matched forbidden pattern: {label}")

    # 2. Validate places.json (v2.0.0: cluster vs poi)
    clusters: set[str] = set()
    pois: set[str] = set()
    missing_coords = 0

    for pid, p in places.items():
        kind = p.get("kind")
        if kind not in VALID_KINDS:
            errors.append(f"[PLACES] '{pid}' invalid or missing kind '{kind}' (expected cluster|poi)")
            continue
        if "suggested_stay" in p:
            errors.append(f"[PLACES] '{pid}' must NOT contain subjective field 'suggested_stay'")

        for req in ("name_zh", "name_en", "summary", "verified_source"):
            if not p.get(req):
                errors.append(f"[PLACES] '{pid}' missing required field '{req}'")

        if kind == "cluster":
            clusters.add(pid)
            for req in ("region", "highlights", "seasonal_notes"):
                if not p.get(req):
                    errors.append(f"[PLACES] cluster '{pid}' missing required field '{req}'")
        else:
            pois.add(pid)
            if p.get("category") not in VALID_CATEGORIES:
                errors.append(f"[PLACES] poi '{pid}' invalid category '{p.get('category')}'")
            if not p.get("parent_cluster"):
                errors.append(f"[PLACES] poi '{pid}' missing required 'parent_cluster'")

        if "description" in p and p["description"] is not None and not isinstance(p["description"], str):
            errors.append(f"[PLACES] '{pid}' field 'description' must be string or null")
        if "visit_highlights" in p and p["visit_highlights"] is not None:
            vh = p["visit_highlights"]
            if not isinstance(vh, list) or not all(isinstance(x, str) for x in vh):
                errors.append(f"[PLACES] '{pid}' field 'visit_highlights' must be an array of strings")

        if not p.get("google_place_id"):
            warnings.append(f"[PLACES] '{pid}' missing google_place_id")
        if p.get("lat") is None or p.get("lng") is None:
            missing_coords += 1

        photo = p.get("photo")
        if photo and not (REPO_DIR / photo).exists():
            errors.append(f"[PLACES] '{pid}' photo not found: {photo}")

    for pid in pois:
        parent = places[pid].get("parent_cluster")
        if parent and parent not in clusters:
            errors.append(f"[PLACES] poi '{pid}' parent_cluster '{parent}' is not a valid cluster")

    if missing_coords:
        warnings.append(f"[PLACES] {missing_coords}/{len(places)} places have null lat/lng (fill before KML export)")

    # 3. Validate legs.json (big transit only)
    valid_leg_endpoints = clusters | {pid for pid in pois if places[pid].get("category") == "hub"}
    for lid, leg in legs.items():
        for endpoint in ("from", "to"):
            ref = leg.get(endpoint)
            if ref not in valid_leg_endpoints:
                errors.append(f"[LEGS] '{lid}' {endpoint}='{ref}' must reference an existing cluster or hub poi")
        for v in leg.get("via", []):
            if v not in places:
                errors.append(f"[LEGS] '{lid}' references unknown via place '{v}'")
        if leg.get("mode") not in VALID_MODES:
            errors.append(f"[LEGS] '{lid}' invalid mode '{leg.get('mode')}'")
        if leg.get("road_risk") not in VALID_RISK:
            errors.append(f"[LEGS] '{lid}' invalid road_risk '{leg.get('road_risk')}'")
        if not isinstance(leg.get("distance_km"), (int, float)) or leg["distance_km"] <= 0:
            errors.append(f"[LEGS] '{lid}' invalid distance_km")
        if not isinstance(leg.get("duration_min"), int) or leg["duration_min"] <= 0:
            errors.append(f"[LEGS] '{lid}' invalid duration_min")

    # 4. Validate each itinerary (v2.0.0 3-level model, strict non-null place_ref)
    route_summaries: list[str] = []
    for rmeta in manifest.get("routes", []):
        rfile = REPO_DIR / rmeta["file"]
        if not rfile.exists():
            errors.append(f"[MANIFEST] Route file missing: {rmeta['file']}")
            continue
        route = load_json(rfile)
        if route.get("id") != rmeta.get("id"):
            errors.append(f"[ROUTE] ID mismatch in {rmeta['file']}: '{route.get('id')}' vs manifest '{rmeta.get('id')}'")
        status = route.get("status")
        if status not in VALID_ROUTE_STATUS:
            errors.append(f"[{route.get('id')}] invalid status '{status}' (expected outline|ready)")

        total_km = 0.0
        total_min = 0
        lodging_nights = 0
        activity_count = 0
        days = route.get("days", [])
        prev_date: dt.date | None = None

        for idx, d in enumerate(days, start=1):
            if "overnight_place" in d:
                errors.append(f"[{route['id']}] D{idx:02d} must NOT use deprecated 'overnight_place'")
            if d.get("day") != idx:
                errors.append(f"[{route['id']}] Day numbering mismatch at index {idx}: got {d.get('day')}")
            try:
                cur_date = dt.date.fromisoformat(d["date"])
            except Exception:
                errors.append(f"[{route['id']}] D{idx:02d} invalid ISO date '{d.get('date')}'")
                continue
            expected_wd = WEEKDAY_ZH[cur_date.weekday()]
            if d.get("weekday") != expected_wd:
                errors.append(f"[{route['id']}] D{idx:02d} ({cur_date}) weekday mismatch: got '{d.get('weekday')}', expected '{expected_wd}'")
            if prev_date and (cur_date - prev_date).days != 1:
                errors.append(f"[{route['id']}] D{idx:02d} non-consecutive date after {prev_date}")
            prev_date = cur_date

            blocks = d.get("blocks")
            if not isinstance(blocks, list) or not blocks:
                errors.append(f"[{route['id']}] D{idx:02d} missing or empty 'blocks' array")
                continue

            last_end: int | None = None
            day_lodging_count = 0

            for bidx, blk in enumerate(blocks, start=1):
                btype = blk.get("type")
                if btype == "leg":
                    lref = blk.get("leg_ref")
                    if lref not in legs:
                        errors.append(f"[{route['id']}] D{idx:02d} block #{bidx} unknown leg_ref '{lref}'")
                    else:
                        total_km += legs[lref]["distance_km"]
                        total_min += legs[lref]["duration_min"]
                    tw = blk.get("time_window")
                    if tw:
                        parsed = parse_time_window(tw)
                        if not parsed:
                            errors.append(f"[{route['id']}] D{idx:02d} block #{bidx} invalid time_window '{tw}'")
                        else:
                            s, e = parsed
                            if e < s:
                                errors.append(f"[{route['id']}] D{idx:02d} block #{bidx} ends before start '{tw}'")
                            if last_end is not None and s < last_end:
                                warnings.append(f"[{route['id']}] D{idx:02d} block #{bidx} ({tw}) overlaps previous time window")
                            last_end = max(last_end or 0, e)
                elif btype == "cluster":
                    cref = blk.get("cluster_ref")
                    if cref not in clusters:
                        errors.append(f"[{route['id']}] D{idx:02d} block #{bidx} cluster_ref '{cref}' is not a valid cluster")
                    acts = blk.get("activities")
                    if not isinstance(acts, list):
                        errors.append(f"[{route['id']}] D{idx:02d} block #{bidx} missing 'activities' array")
                        continue
                    if status == "ready" and not acts:
                        errors.append(f"[{route['id']}] D{idx:02d} block #{bidx} ({cref}) has empty activities in 'ready' route")

                    for aidx, act in enumerate(acts, start=1):
                        activity_count += 1
                        if "title" in act:
                            errors.append(f"[{route['id']}] D{idx:02d} block #{bidx} act #{aidx} must NOT duplicate 'title' (use places.json name_zh + optional 'action')")
                        if "category" in act:
                            errors.append(f"[{route['id']}] D{idx:02d} block #{bidx} act #{aidx} must NOT duplicate 'category' (inherited from places.json)")

                        pref = act.get("place_ref")
                        if not pref or pref not in pois:
                            errors.append(f"[{route['id']}] D{idx:02d} block #{bidx} act #{aidx} place_ref '{pref}' must reference an existing poi in places.json")
                        else:
                            if places[pref].get("parent_cluster") != cref:
                                warnings.append(
                                    f"[{route['id']}] D{idx:02d} block #{bidx} act #{aidx} poi '{pref}' "
                                    f"parent_cluster is '{places[pref].get('parent_cluster')}', placed under '{cref}'"
                                )
                            if places[pref].get("category") == "lodging":
                                day_lodging_count += 1

                        if act.get("priority") not in VALID_PRIORITY:
                            errors.append(f"[{route['id']}] D{idx:02d} block #{bidx} act #{aidx} invalid priority '{act.get('priority')}'")
                        tfp = act.get("transit_from_prev")
                        if tfp is not None and not isinstance(tfp, str):
                            errors.append(f"[{route['id']}] D{idx:02d} block #{bidx} act #{aidx} transit_from_prev must be string or null")
                        tw = act.get("time_window")
                        if tw:
                            parsed = parse_time_window(tw)
                            if not parsed:
                                errors.append(f"[{route['id']}] D{idx:02d} block #{bidx} act #{aidx} invalid time_window '{tw}'")
                            else:
                                s, e = parsed
                                if e < s:
                                    errors.append(f"[{route['id']}] D{idx:02d} block #{bidx} act #{aidx} ends before start '{tw}'")
                                if last_end is not None and s < last_end:
                                    warnings.append(f"[{route['id']}] D{idx:02d} block #{bidx} act #{aidx} ({tw}) overlaps previous time window")
                                last_end = max(last_end or 0, e)
                else:
                    errors.append(f"[{route['id']}] D{idx:02d} block #{bidx} invalid type '{btype}' (expected cluster|leg)")

            if day_lodging_count:
                lodging_nights += 1

        route_summaries.append(
            f"  - {route['code']} ({route['id']} | {status}): "
            f"{len(days)} days, {activity_count} poi activities ({lodging_nights} lodging nights), "
            f"{total_km:.1f} km verified legs, {fmt_duration(total_min)} net transit"
        )

    print("=== Travel Data Validation Report (Schema v2.0.0) ===")
    print(f"Places: {len(places)} ({len(clusters)} clusters, {len(pois)} pois) | Big-Transit Legs: {len(legs)} | Guide sections: {len(guide_data)}")
    print("Routes:")
    for s in route_summaries:
        print(s)

    if warnings:
        print(f"\nWarnings ({len(warnings)}):")
        for w in warnings:
            print(f"  ! {w}")

    if errors:
        print(f"\nErrors ({len(errors)}):")
        for e in errors:
            print(f"  x {e}")
        return 1

    print("\n[OK] All v2.0.0 schema, reference, calendar, and privacy checks passed.")
    return 0


def cmd_export_sheet() -> int:
    manifest = load_json(DATA_DIR / "manifest.json")
    places = load_json(REPO_DIR / manifest["data_files"]["places"])["places"]
    legs = load_json(REPO_DIR / manifest["data_files"]["legs"])["legs"]
    EXPORTS_DIR.mkdir(parents=True, exist_ok=True)

    headers = [
        "Day", "Date", "Weekday", "Ramadan", "Day_Lodging",
        "Level", "Category_or_Mode", "Cluster", "Time_Window",
        "Place_or_Leg", "Action", "Transit_From_Prev", "Distance_km", "Net_Min",
        "Priority_or_Risk", "Notes", "Google_Maps_URL",
    ]

    for rmeta in manifest.get("routes", []):
        route = load_json(REPO_DIR / rmeta["file"])
        out_csv = EXPORTS_DIR / f"{route['id']}-sync.csv"
        rows: list[list[Any]] = []

        for d in route.get("days", []):
            day_lodging = " / ".join(extract_day_lodgings(d, places))
            ramadan_str = "是" if d.get("ramadan") else "否"

            for blk in d.get("blocks", []):
                if blk["type"] == "leg":
                    leg = legs[blk["leg_ref"]]
                    f_name = places[leg["from"]]["name_zh"]
                    t_name = places[leg["to"]]["name_zh"]
                    note = blk.get("note") or leg.get("road_note", "")
                    rows.append([
                        f"D{d['day']:02d}", d["date"], d["weekday"], ramadan_str, day_lodging,
                        "大交通", leg["mode"], f"{f_name} → {t_name}", blk.get("time_window", ""),
                        f"{f_name} → {t_name}", "", "", leg["distance_km"], leg["duration_min"],
                        leg["road_risk"], note, leg.get("maps_url", ""),
                    ])
                elif blk["type"] == "cluster":
                    cluster = places[blk["cluster_ref"]]
                    cname = cluster["name_zh"]
                    acts = blk.get("activities", [])
                    if not acts:
                        maps_url = (
                            f"https://www.google.com/maps/search/?api=1&query={cluster['name_en'].replace(' ', '+')}"
                            f"&query_place_id={cluster['google_place_id']}"
                            if cluster.get("google_place_id") else ""
                        )
                        rows.append([
                            f"D{d['day']:02d}", d["date"], d["weekday"], ramadan_str, day_lodging,
                            "大节点", "cluster", cname, "",
                            cname, "", "", "", "", "", cluster.get("summary", ""), maps_url,
                        ])
                        continue
                    for act in acts:
                        p = places[act["place_ref"]]
                        maps_url = (
                            f"https://www.google.com/maps/search/?api=1&query={p['name_en'].replace(' ', '+')}"
                            f"&query_place_id={p['google_place_id']}"
                            if p.get("google_place_id") else ""
                        )
                        rows.append([
                            f"D{d['day']:02d}", d["date"], d["weekday"], ramadan_str, day_lodging,
                            "小节点", CATEGORY_ZH.get(p["category"], p["category"]), cname, act.get("time_window", ""),
                            p["name_zh"], act.get("action", ""), act.get("transit_from_prev") or "", "", act.get("duration_min", ""),
                            act.get("priority", ""), act.get("note", ""), maps_url,
                        ])

        with out_csv.open("w", encoding="utf-8-sig", newline="") as f:
            writer = csv.writer(f)
            writer.writerow(headers)
            writer.writerows(rows)
        print(f"[EXPORT] Wrote {out_csv.relative_to(REPO_DIR)} ({len(rows)} rows)")

    return 0


def format_day_tags(days: list[int]) -> str:
    if not days:
        return ""
    uniq = sorted(set(days))
    ranges: list[str] = []
    start = prev = uniq[0]
    for d in uniq[1:]:
        if d == prev + 1:
            prev = d
        else:
            ranges.append(f"D{start:02d}" if start == prev else f"D{start:02d}-D{prev:02d}")
            start = prev = d
    ranges.append(f"D{start:02d}" if start == prev else f"D{start:02d}-D{prev:02d}")
    return f"[{','.join(ranges)}] "


def add_kml_style(doc: ET.Element, style_id: str, icon_href: str, color: str | None = None, scale: float = 1.1) -> None:
    st = ET.SubElement(doc, "Style", id=style_id)
    ist = ET.SubElement(st, "IconStyle")
    if color:
        ET.SubElement(ist, "color").text = color
    ET.SubElement(ist, "scale").text = str(scale)
    icon = ET.SubElement(ist, "Icon")
    ET.SubElement(icon, "href").text = icon_href


def cmd_export_kml() -> int:
    manifest = load_json(DATA_DIR / "manifest.json")
    places = load_json(REPO_DIR / manifest["data_files"]["places"])["places"]
    EXPORTS_DIR.mkdir(parents=True, exist_ok=True)

    # Index default (primary) route activities so KML distinguishes must/optional/lodging/dining/hub + day tags
    default_id = manifest.get("default_route_id")
    default_route = None
    for rmeta in manifest.get("routes", []):
        if rmeta["id"] == default_id:
            default_route = load_json(REPO_DIR / rmeta["file"])
            break

    route_code = default_route.get("code", "A") if default_route else "A"
    poi_usage: dict[str, dict[str, Any]] = {}
    cluster_days: dict[str, list[int]] = {}
    if default_route:
        for d in default_route.get("days", []):
            day_num = d["day"]
            for blk in d.get("blocks", []):
                if blk.get("type") != "cluster":
                    continue
                cluster_days.setdefault(blk["cluster_ref"], []).append(day_num)
                for act in blk.get("activities", []):
                    pref = act["place_ref"]
                    info = poi_usage.setdefault(pref, {"days": [], "priorities": set(), "actions": []})
                    info["days"].append(day_num)
                    if act.get("priority"):
                        info["priorities"].add(act["priority"])
                    if act.get("action"):
                        info["actions"].append(f"D{day_num:02d}: {act['action']}")

    kml = ET.Element("kml", xmlns="http://www.opengis.net/kml/2.2")
    doc = ET.SubElement(kml, "Document")
    ET.SubElement(doc, "name").text = manifest["trip"]["title"]

    # Distinct icons & colors for Google My Maps / Google Earth
    add_kml_style(doc, "style-sight-must", "https://maps.google.com/mapfiles/kml/paddle/red-stars.png", scale=1.2)
    add_kml_style(doc, "style-sight-optional", "https://maps.google.com/mapfiles/kml/paddle/ylw-circle.png", scale=1.05)
    add_kml_style(doc, "style-lodging", "https://maps.google.com/mapfiles/kml/shapes/lodging.png", color="ffeb6325", scale=1.15)
    add_kml_style(doc, "style-dining", "https://maps.google.com/mapfiles/kml/shapes/dining.png", color="ff2f8b55", scale=1.15)
    add_kml_style(doc, "style-hub", "https://maps.google.com/mapfiles/kml/shapes/airports.png", color="ff616161", scale=1.1)
    add_kml_style(doc, "style-cluster", "https://maps.google.com/mapfiles/kml/paddle/wht-blank.png", scale=0.95)
    add_kml_style(doc, "style-extra", "https://maps.google.com/mapfiles/kml/paddle/purple-circle.png", scale=0.95)

    folder_order = [
        f"{route_code}线 · 必去游览 (Must)",
        f"{route_code}线 · 可选游览 (Optional)",
        f"{route_code}线 · 住宿 (Lodging)",
        f"{route_code}线 · 餐饮 (Dining)",
        f"{route_code}线 · 交通枢纽 (Hub)",
        "大节点 · 城市锚点 (Clusters)",
        "其他/备选线点位 (Extras)",
    ]
    folders: dict[str, list[tuple[int, str, str, str, dict[str, Any]]]] = {k: [] for k in folder_order}
    skipped: list[str] = []
    exported = 0

    for pid, p in places.items():
        if p.get("lat") is None or p.get("lng") is None:
            skipped.append(pid)
            continue

        if p["kind"] == "cluster":
            days = cluster_days.get(pid, [])
            sort_day = min(days) if days else 99
            label = f"{format_day_tags(days)}{p['name_zh']} ({p['name_en']})"
            folders["大节点 · 城市锚点 (Clusters)"].append((sort_day, pid, label, "#style-cluster", p))
            continue

        cat = p["category"]
        usage = poi_usage.get(pid)
        if usage:
            days = usage["days"]
            sort_day = min(days)
            day_tag = format_day_tags(days)
            label = f"{day_tag}{p['name_zh']} ({p['name_en']})"
            if cat == "sight":
                if "must" in usage["priorities"]:
                    folders[f"{route_code}线 · 必去游览 (Must)"].append((sort_day, pid, label, "#style-sight-must", p))
                else:
                    folders[f"{route_code}线 · 可选游览 (Optional)"].append((sort_day, pid, label, "#style-sight-optional", p))
            elif cat == "lodging":
                folders[f"{route_code}线 · 住宿 (Lodging)"].append((sort_day, pid, label, "#style-lodging", p))
            elif cat == "dining":
                folders[f"{route_code}线 · 餐饮 (Dining)"].append((sort_day, pid, label, "#style-dining", p))
            else:
                folders[f"{route_code}线 · 交通枢纽 (Hub)"].append((sort_day, pid, label, "#style-hub", p))
        else:
            cat_zh = CATEGORY_ZH.get(cat, cat)
            label = f"[{cat_zh}] {p['name_zh']} ({p['name_en']})"
            folders["其他/备选线点位 (Extras)"].append((99, pid, label, "#style-extra", p))

    for fname in folder_order:
        items = sorted(folders[fname], key=lambda x: (x[0], x[1]))
        if not items:
            continue
        folder = ET.SubElement(doc, "Folder")
        ET.SubElement(folder, "name").text = fname
        for _, pid, label, style_url, p in items:
            pm = ET.SubElement(folder, "Placemark")
            ET.SubElement(pm, "name").text = label
            ET.SubElement(pm, "styleUrl").text = style_url
            desc_parts = [p.get("summary", "")]
            usage = poi_usage.get(pid)
            if usage and usage["actions"]:
                desc_parts.append("安排: " + "；".join(usage["actions"]))
            if p.get("description"):
                desc_parts.append(p["description"])
            if p.get("highlights"):
                desc_parts.append("看点: " + " / ".join(p["highlights"]))
            if p.get("visit_highlights"):
                desc_parts.append("游览看点: " + " / ".join(p["visit_highlights"]))
            if p.get("opening_hours"):
                desc_parts.append("开放: " + p["opening_hours"])
            if p.get("ticket_mad") is not None:
                desc_parts.append(f"参考门票: {p['ticket_mad']} MAD")
            if p.get("tips"):
                desc_parts.append("贴士: " + p["tips"])
            ET.SubElement(pm, "description").text = "\n".join(filter(None, desc_parts))
            pt = ET.SubElement(pm, "Point")
            ET.SubElement(pt, "coordinates").text = f"{p['lng']},{p['lat']},0"
            exported += 1

    out_kml = EXPORTS_DIR / "morocco-2027.kml"
    ET.ElementTree(kml).write(out_kml, encoding="utf-8", xml_declaration=True)
    print(f"[EXPORT] Wrote {out_kml.relative_to(REPO_DIR)} ({exported} placemarks across {sum(1 for f in folder_order if folders[f])} styled layers)")
    for fname in folder_order:
        if folders[fname]:
            print(f"  - {fname}: {len(folders[fname])}")
    if skipped:
        print(f"[WARN] Skipped {len(skipped)} places missing verified lat/lng: {', '.join(skipped)}")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Validate and export Schema v2.0.0 travel data.")
    sub = parser.add_subparsers(dest="command", required=True)

    p_val = sub.add_parser("validate", help="Validate JSON schema, references, dates, and privacy rules.")
    p_val.add_argument("--blocklist", help="Optional path to external newline-delimited regex blocklist file.")

    sub.add_parser("export-sheet", help="Export Itinerary_Sync CSV files to exports/.")
    sub.add_parser("export-kml", help="Export layered KML to exports/.")

    args = parser.parse_args()
    if args.command == "validate":
        return cmd_validate(args.blocklist)
    if args.command == "export-sheet":
        return cmd_export_sheet()
    if args.command == "export-kml":
        return cmd_export_kml()
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
