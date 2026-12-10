#!/usr/bin/env python3
"""
Export Active Directory people who are NOT already in users.csv (read-only).

Accounts already in users.csv (same login ID, email or Emp ID) are skipped.
Everyone else is written to a CSV whose first columns are exactly the
users.csv columns, pre-filled from AD, followed by extra AD details that help
decide who is a real employee (Office/Emp ID, description, manager, OU,
created, last sign-in, ...).

To add people to Gnomon: fill in the blank users.csv columns (Emp ID,
New Designation, Dept, approvers) for the rows you want, copy those rows'
first nine columns into your full users.csv, and upload that. Do not upload
this file on its own: the users CSV import is the full directory.

Needs the ldap3 package (see ad_compare_users.py).

Example:
  python3 scripts/ad_export_users.py --url ldaps://dc01.example.com \\
      --base-dn "DC=example,DC=com" --bind-dn "CN=svc-gnomon,DC=example,DC=com" \\
      --csv data/users.csv --out ad-new-users.csv --insecure
"""

from __future__ import annotations

import argparse
import csv
import datetime as dt
import getpass
import os
import re
import sys
from collections import Counter

from ad_compare_users import DEFAULT_CODE_PATTERN, DEFAULT_FILTER, emp_id_in_ad, first, read_ad, read_csv

USERS_CSV_COLUMNS = ["Emp ID", "User ID", "Mail ID", "Emp name", "New Designation", "Dept",
                     "Leave Approver 1", "Leave Approver 2", "Email Triggers"]
EXTRA_COLUMNS = ["AD account", "Looks like", "AD Office", "AD employeeID", "AD description",
                 "AD company", "AD manager", "AD phone", "AD mobile", "AD OU", "AD created",
                 "AD last sign-in", "AD account expires", "AD UPN", "AD DN"]
ATTRIBUTES = ["sAMAccountName", "userPrincipalName", "mail", "displayName", "givenName", "sn",
              "department", "title", "company", "employeeID", "employeeNumber",
              "physicalDeliveryOfficeName", "description", "manager", "telephoneNumber", "mobile",
              "userAccountControl", "whenCreated", "lastLogonTimestamp", "accountExpires"]


def date_text(entry: dict, name: str) -> str:
    """AD dates as YYYY-MM-DD; 'never' for unset sign-ins / non-expiring accounts."""
    value = entry.get(name)
    if isinstance(value, list):
        value = value[0] if value else None
    if value in (None, "", 0, "0"):
        return "never"
    if isinstance(value, dt.datetime):
        return "never" if value.year <= 1601 or value.year >= 9999 else value.date().isoformat()
    try:  # Raw Windows file time (100 ns since 1601).
        number = int(value)
        if number <= 0 or number >= 0x7FFFFFFFFFFFFFFF:
            return "never"
        return (dt.datetime(1601, 1, 1) + dt.timedelta(microseconds=number // 10)).date().isoformat()
    except (TypeError, ValueError):
        return str(value)[:10]


BINARY_SKIP = {"thumbnailPhoto", "jpegPhoto", "userCertificate", "msExchMailboxSecurityDescriptor",
               "msExchSafeSendersHash", "msExchBlockedSendersHash", "msExchSafeRecipientsHash",
               "logonHours", "userParameters", "msRTCSIP-UserRoutingGroupId", "mS-DS-ConsistencyGuid"}
MAX_CELL = 32_000  # Excel's cell limit is 32,767 characters.


def cell(name: str, value: object) -> str:
    """Any AD attribute as text: lists joined with ' | ', dates as ISO, binary summarised."""
    values = value if isinstance(value, list) else [value]
    parts = []
    for item in values:
        if item is None:
            continue
        if isinstance(item, (bytes, bytearray)):
            if name in BINARY_SKIP:
                parts.append(f"<binary {len(item)} bytes>")
                continue
            try:
                parts.append(item.decode("utf-8"))
            except UnicodeDecodeError:
                parts.append(item.hex())
        elif isinstance(item, dt.datetime):
            parts.append("never" if item.year <= 1601 or item.year >= 9999
                         else item.isoformat(sep=" ", timespec="seconds"))
        else:
            parts.append(str(item))
    text = " | ".join(part.strip() for part in parts)
    return text if len(text) <= MAX_CELL else text[:MAX_CELL] + " …(truncated)"


def organisational_unit(dn: str) -> str:
    """OU path, innermost first, e.g. 'Interns/Users/Mumbai'."""
    return "/".join(part[3:] for part in re.split(r"(?<!\\),", dn) if part.upper().startswith("OU="))


def export_raw(args: argparse.Namespace, password: str) -> None:
    """All accounts, all attributes, nothing compared or filtered out."""
    ad = read_ad(args, password, ["*"])
    rows = []
    for p in ad:
        row = {"Account": "disabled" if p["_disabled"] else "enabled",
               "OU": organisational_unit(p["_dn"]),
               "DN": p["_dn"]}
        row.update({name: cell(name, value) for name, value in p.items() if not name.startswith("_")})
        rows.append(row)
    filled = Counter(key for row in rows for key, value in row.items() if value)
    preferred = ["Account", "sAMAccountName", "displayName", "givenName", "sn", "mail",
                 "userPrincipalName", "physicalDeliveryOfficeName", "employeeID", "department",
                 "title", "description", "OU", "whenCreated", "lastLogonTimestamp", "memberOf", "DN"]
    columns = [c for c in preferred if c in filled] + sorted(
        (c for c in filled if c not in preferred), key=lambda c: (-filled[c], c.lower()))
    rows.sort(key=lambda r: (r["Account"] != "enabled", r.get("sAMAccountName", "").lower()))
    with open(args.out, "w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=columns, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(rows)
    enabled = sum(r["Account"] == "enabled" for r in rows)
    print(f"Written: {len(rows)} accounts ({enabled} enabled, {len(rows) - enabled} disabled), "
          f"{len(columns)} columns -> {args.out}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--url", required=True)
    parser.add_argument("--base-dn", required=True)
    parser.add_argument("--bind-dn", default="")
    parser.add_argument("--csv", default="data/users.csv", help="Existing users.csv to skip")
    parser.add_argument("--out", default="ad-new-users.csv")
    parser.add_argument("--filter", default=DEFAULT_FILTER)
    parser.add_argument("--raw", action="store_true",
                        help="Every AD account (enabled and disabled) with every attribute; "
                             "users.csv is not used")
    parser.add_argument("--all-columns", action="store_true",
                        help="Add every attribute AD holds for each account (one column each)")
    parser.add_argument("--include-existing", action="store_true",
                        help="Also list people already in users.csv")
    parser.add_argument("--include-disabled", action="store_true",
                        help="Also list accounts that are disabled in AD")
    parser.add_argument("--emp-id-attrs", default="employeeID,physicalDeliveryOfficeName,employeeNumber")
    parser.add_argument("--code-pattern", default=DEFAULT_CODE_PATTERN)
    parser.add_argument("--start-tls", action="store_true")
    parser.add_argument("--insecure", action="store_true")
    parser.add_argument("--legacy-tls", action="store_true")
    parser.add_argument("--password-stdin", action="store_true")
    args = parser.parse_args()

    if args.password_stdin:
        password = sys.stdin.readline().rstrip("\n")
    else:
        password = os.environ.get("AD_BIND_PASSWORD") or (
            getpass.getpass(f"Password for {args.bind_dn}: ") if args.bind_dn else "")

    if args.raw:
        export_raw(args, password)
        return

    code = re.compile(args.code_pattern, re.I)
    id_attrs = [a.strip() for a in args.emp_id_attrs.split(",") if a.strip()]
    existing = read_csv(args.csv)
    known_logins = {r["User ID"].strip().lower() for r in existing if r["User ID"].strip()}
    known_mails = {r["Mail ID"].strip().lower() for r in existing if r["Mail ID"].strip()}
    known_codes = {r["Emp ID"].strip().upper() for r in existing if r["Emp ID"].strip()}

    ad = read_ad(args, password, ["*"] if args.all_columns else ATTRIBUTES)
    names_by_dn = {p["_dn"].lower(): first(p, "displayName") or first(p, "sAMAccountName") for p in ad}

    rows, skipped = [], Counter()
    for p in ad:
        login = first(p, "sAMAccountName").lower()
        mails = {first(p, "mail").lower(), first(p, "userPrincipalName").lower()} - {""}
        ad_code, _ = emp_id_in_ad(p, id_attrs, code)
        in_csv = bool(login in known_logins or mails & known_mails or (ad_code and ad_code in known_codes))
        if in_csv and not args.include_existing:
            skipped["already in users.csv"] += 1
            continue
        if p["_disabled"] and not args.include_disabled:
            skipped["disabled in AD"] += 1
            continue
        last = date_text(p, "lastLogonTimestamp")
        looks = ("in users.csv" if in_csv
                 else "employee (has Emp ID)" if ad_code
                 else "check: never signed in, no Emp ID" if last == "never"
                 else "check: no Emp ID")
        manager_dn = first(p, "manager")
        rows.append({
            "Emp ID": ad_code,
            "User ID": login,
            "Mail ID": first(p, "mail").lower(),
            "Emp name": first(p, "displayName")
            or f"{first(p, 'givenName')} {first(p, 'sn')}".strip(),
            "New Designation": first(p, "title"),
            "Dept": first(p, "department"),
            "Leave Approver 1": "",
            "Leave Approver 2": "",
            "Email Triggers": "",
            "AD account": "disabled" if p["_disabled"] else "enabled",
            "Looks like": looks,
            "AD Office": first(p, "physicalDeliveryOfficeName"),
            "AD employeeID": first(p, "employeeID"),
            "AD description": first(p, "description"),
            "AD company": first(p, "company"),
            "AD manager": names_by_dn.get(manager_dn.lower(), manager_dn) if manager_dn else "",
            "AD phone": first(p, "telephoneNumber"),
            "AD mobile": first(p, "mobile"),
            "AD OU": organisational_unit(p["_dn"]),
            "AD created": date_text(p, "whenCreated"),
            "AD last sign-in": last,
            "AD account expires": date_text(p, "accountExpires"),
            "AD UPN": first(p, "userPrincipalName"),
            "AD DN": p["_dn"],
            "In users.csv": "yes" if in_csv else "no",
            **({f"ad:{name}": cell(name, value) for name, value in p.items()
                if not name.startswith("_")} if args.all_columns else {}),
        })

    rows.sort(key=lambda r: (r["AD account"], not r["Emp ID"], r["Looks like"], r["Emp name"].lower()))
    columns = USERS_CSV_COLUMNS + EXTRA_COLUMNS + (["In users.csv"] if args.include_existing else [])
    if args.all_columns:
        # Most commonly filled attributes first, then alphabetical.
        filled = Counter(key for row in rows for key, value in row.items()
                         if key.startswith("ad:") and value)
        columns += sorted(filled, key=lambda key: (-filled[key], key.lower()))
    with open(args.out, "w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=columns, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(rows)

    print(f"AD accounts read: {len(ad)}")
    for reason, count in skipped.items():
        print(f"  skipped, {reason}: {count}")
    print(f"Written: {len(rows)} people, {len(columns)} columns -> {args.out}")
    for label, count in Counter(r["Looks like"] for r in rows).most_common():
        print(f"  {label}: {count}")
    print(f"  OUs: {dict(Counter(r['AD OU'] or '(none)' for r in rows).most_common(8))}")
    print("\nFill in Emp ID, New Designation and Dept (and approvers) for the people to add, then copy\n"
          "those rows' first nine columns into your full users.csv before uploading it.")


if __name__ == "__main__":
    main()
