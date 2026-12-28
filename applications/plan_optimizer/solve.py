"""One CP-SAT solve over validated, JSON planning inputs."""
import json
import sys
from collections import defaultdict
from datetime import date, timedelta
from math import ceil

from ortools.sat.python import cp_model


def solve(plan):
    first = date.fromisoformat(plan["start"])
    last = date.fromisoformat(plan["end"])
    dates = [
        day.isoformat()
        for i in range((last - first).days + 1)
        if (day := first + timedelta(days=i)).weekday() < 5
    ]
    members = plan["members"]
    issues = plan["issues"]
    model = cp_model.CpModel()
    windows = {
        member["id"]: [i for i, day in enumerate(dates) if day not in member["leave"]]
        for member in members
    }
    capacity = {
        member["id"]: len(windows[member["id"]]) * member["capacity"] // 100
        for member in members
    }
    occupation = defaultdict(list)
    candidates = {}
    no_match = set()
    available = set()
    chosen = {}
    starts = {}
    ends = {}
    weights = {"Highest": 8, "High": 4, "Medium": 2, "Low": 1, "Lowest": 1}

    for issue in issues:
        key = issue["key"]
        duration = ceil(issue["days"])
        starts[key] = model.new_int_var(0, len(dates) - 1, f"start_{key}")
        ends[key] = model.new_int_var(0, len(dates) - 1, f"end_{key}")
        chosen[key] = model.new_bool_var(f"chosen_{key}")
        candidates[key] = []
        eligible = [
            member for member in members
            if (issue["assignee"] == member["id"] if issue["assignee"] else set(issue["skills"]) <= set(member["skills"]))
        ]
        if not eligible:
            no_match.add(key)
        for member in eligible:
            member_id = member["id"]
            days = windows[member_id]
            if capacity[member_id] < duration:
                continue
            for index in range(len(days) - duration + 1):
                worked = days[index:index + duration]
                option = model.new_bool_var(f"option_{key}_{member_id}_{index}")
                candidates[key].append((option, member, worked))
                model.add(starts[key] == worked[0]).only_enforce_if(option)
                model.add(ends[key] == worked[-1]).only_enforce_if(option)
                for day in worked:
                    occupation[member_id, day].append(option)
        if candidates[key]:
            available.add(key)
        model.add(sum(option for option, _, _ in candidates[key]) == chosen[key])
        model.add(starts[key] == 0).only_enforce_if(chosen[key].Not())
        model.add(ends[key] == 0).only_enforce_if(chosen[key].Not())

    for options in occupation.values():
        model.add_at_most_one(options)
    for member in members:
        member_id = member["id"]
        model.add(sum(option for day in windows[member_id] for option in occupation[member_id, day]) <= capacity[member_id])
    for dependency in plan["dependencies"]:
        before, after = dependency["before"], dependency["after"]
        model.add(chosen[after] <= chosen[before])
        model.add(ends[before] < starts[after]).only_enforce_if(chosen[after])

    # Prefer more priority-weighted work, then earlier finishes for otherwise equal plans.
    importance = sum(chosen[issue["key"]] * weights.get(issue["priority"], 2) for issue in issues)
    model.maximize(importance * (len(issues) * len(dates) + 1) - sum(ends.values()))
    solver = cp_model.CpSolver()
    solver.parameters.max_time_in_seconds = 10
    solver.parameters.num_workers = 4
    status = solver.solve(model)
    if status not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        raise RuntimeError(f"Scheduling did not produce a result ({solver.status_name(status)}).")

    assignments = []
    scheduled_keys = {key for key, value in chosen.items() if solver.value(value)}
    for issue in issues:
        key = issue["key"]
        if key not in scheduled_keys:
            continue
        _, member, worked = next(entry for entry in candidates[key] if solver.value(entry[0]))
        assignments.append({
            "key": key, "title": issue["title"], "url": issue["url"],
            "owner": member["name"], "memberId": member["id"],
            "dates": [dates[i] for i in worked],
            "estimate": issue["days"], "estimateSource": issue["estimateSource"],
        })

    unscheduled = []
    for issue in issues:
        key = issue["key"]
        if key in scheduled_keys:
            continue
        unmet = [dep["before"] for dep in plan["dependencies"] if dep["after"] == key and dep["before"] not in scheduled_keys]
        reason = "No room within team capacity and dependency order."
        if key in no_match:
            reason = "No team member matches the required skills."
        elif key not in available:
            reason = "No eligible team member has enough available days."
        elif unmet:
            reason = "Depends on unscheduled work: " + ", ".join(unmet) + "."
        unscheduled.append({"key": key, "title": issue["title"], "reason": reason})
    return {
        "dates": dates, "assignments": sorted(assignments, key=lambda item: (item["dates"][0], item["key"])),
        "unscheduled": unscheduled, "solverStatus": solver.status_name(status),
        "capacityDays": sum(capacity.values()),
        "usedDays": sum(len(item["dates"]) for item in assignments),
    }


if __name__ == "__main__":
    json.dump(solve(json.load(sys.stdin)), sys.stdout)
