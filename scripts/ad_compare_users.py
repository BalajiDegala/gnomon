#!/usr/bin/env python3
"""
Compare Active Directory with the HR users.csv (read-only).

For every row in users.csv it finds the AD account (by login ID, then email,
then Emp ID) and checks whether AD holds the same Emp ID, login, email, name,
department and designation. It also lists enabled AD accounts that are not in
users.csv, flagging those that carry an Emp ID-like code (probably real staff)
and those that don't (probably service, test or temp accounts).

Nothing is changed in AD or Gnomon. The bind password is asked for at the
prompt (or read from AD_BIND_PASSWORD / --password-stdin) and never stored.

Needs the ldap3 package:  python3 -m pip install --user ldap3

Example:
  python3 scripts/ad_compare_users.py \\
      --url ldaps://dc01.example.com --base-dn "DC=example,DC=com" \\
      --bind-dn "CN=svc-gnomon,OU=Service Accounts,DC=example,DC=com" \\
      --csv data/users.csv --out ad-vs-users-report.csv
"""

from __future__ import annotations

import argparse
import csv
import getpass
import os
import re
import ssl
import sys
from collections import Counter, defaultdict

try:
    from ldap3 import SUBTREE, Connection, Server, Tls
    from ldap3.core.exceptions import LDAPException
except ImportError:
    sys.exit("This script needs ldap3:  python3 -m pip install --user ldap3")

DEFAULT_FILTER = "(&(objectCategory=person)(objectClass=user)(mail=*))"
ATTRIBUTES = [
    "sAMAccountName",
    "userPrincipalName",
    "mail",
    "displayName",
    "givenName",
    "sn",
    "department",
    "title",
    "employeeID",
    "employeeNumber",
    "physicalDeliveryOfficeName",
    "description",
    "userAccountControl",
    "whenCreated",
]
# Emp IDs look like DDIC153 / DDIH100 / DDII042; change with --code-pattern.
DEFAULT_CODE_PATTERN = r"^DDI[A-Z]?\d{2,}$"


def first(entry: dict, name: str) -> str:
    value = entry.get(name)
    if isinstance(value, list):
        value = value[0] if value else None
    if value is None:
        return ""
    return str(value).strip()


def norm(value: str) -> str:
    return re.sub(r"\s+", " ", (value or "").strip()).lower()


def same(left: str, right: str) -> str:
    """MATCH / DIFFERENT / MISSING_IN_AD / MISSING_IN_CSV / BOTH_EMPTY."""
    if not left and not right:
        return "BOTH_EMPTY"
    if not right:
        return "MISSING_IN_AD"
    if not left:
        return "MISSING_IN_CSV"
    return "MATCH" if norm(left) == norm(right) else "DIFFERENT"


def read_csv(path: str) -> list[dict]:
    with open(path, encoding="utf-8-sig", newline="") as handle:
        rows = list(csv.DictReader(handle))
    needed = {"Emp ID", "User ID", "Mail ID", "Emp name", "New Designation", "Dept"}
    missing = needed - set(rows[0].keys() if rows else [])
    if missing:
        sys.exit(f"{path} is missing columns: {', '.join(sorted(missing))}")
    return rows


def connect(args: argparse.Namespace, password: str, legacy: bool) -> Connection:
    tls = Tls(validate=ssl.CERT_NONE if args.insecure else ssl.CERT_REQUIRED,
              # Older domain controllers use DH keys that current OpenSSL refuses.
              ciphers="DEFAULT:@SECLEVEL=1" if legacy else None)
    server = Server(args.url, use_ssl=args.url.lower().startswith("ldaps://"), tls=tls,
                    connect_timeout=10)
    conn = Connection(server, user=args.bind_dn or None, password=password or None,
                      auto_bind=False, receive_timeout=60, read_only=True)
    conn.open()
    return conn


def read_ad(args: argparse.Namespace, password: str,
            attributes: list[str] | None = None) -> list[dict]:
    try:
        conn = connect(args, password, args.legacy_tls)
    except LDAPException as error:
        if "DH_KEY_TOO_SMALL" in str(error) and not args.legacy_tls:
            print("Note: the AD server uses a weak TLS key; retrying with --legacy-tls.",
                  file=sys.stderr)
            conn = connect(args, password, True)
        else:
            sys.exit(f"Could not connect to {args.url}: {error}")
    if args.start_tls:
        conn.start_tls()
    if not conn.bind():
        sys.exit(f"Could not sign in to AD: {conn.result.get('description')} "
                 f"{conn.result.get('message', '')}".strip())
    entries = conn.extend.standard.paged_search(
        search_base=args.base_dn, search_filter=args.filter, search_scope=SUBTREE,
        attributes=attributes or ATTRIBUTES, paged_size=500, generator=False)
    conn.unbind()
    people = []
    for item in entries:
        if item.get("type") != "searchResEntry":
            continue
        attrs = dict(item["attributes"])
        control = attrs.get("userAccountControl") or 0
        try:
            control = int(control[0] if isinstance(control, list) else control)
        except (TypeError, ValueError):
            control = 0
        attrs["_dn"] = item["dn"]
        attrs["_disabled"] = bool(control & 2)
        people.append(attrs)
    return people


def emp_id_in_ad(entry: dict, id_attrs: list[str], code: re.Pattern) -> tuple[str, str]:
    """First Emp ID-like value and the attribute it came from."""
    for attr in id_attrs:
        value = first(entry, attr)
        if value and (attr == "employeeID" or code.match(value.upper())):
            return value.upper(), attr
    return "", ""


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--url", required=True, help="ldap://host or ldaps://host[:port]")
    parser.add_argument("--base-dn", required=True)
    parser.add_argument("--bind-dn", default="", help="Service account DN (or user@domain)")
    parser.add_argument("--csv", default="data/users.csv")
    parser.add_argument("--out", default="ad-vs-users-report.csv")
    parser.add_argument("--filter", default=DEFAULT_FILTER, help="Same as Gnomon's sync filter")
    parser.add_argument("--emp-id-attrs", default="employeeID,physicalDeliveryOfficeName,employeeNumber",
                        help="AD attributes that may hold the Emp ID, in order")
    parser.add_argument("--code-pattern", default=DEFAULT_CODE_PATTERN)
    parser.add_argument("--start-tls", action="store_true")
    parser.add_argument("--insecure", action="store_true", help="Accept self-signed certificates")
    parser.add_argument("--legacy-tls", action="store_true",
                        help="Allow the weak TLS keys some older domain controllers use")
    parser.add_argument("--password-stdin", action="store_true", help="Read the bind password from stdin")
    args = parser.parse_args()

    if args.password_stdin:
        password = sys.stdin.readline().rstrip("\n")
    else:
        password = os.environ.get("AD_BIND_PASSWORD") or (
            getpass.getpass(f"Password for {args.bind_dn}: ") if args.bind_dn else "")

    code = re.compile(args.code_pattern, re.I)
    id_attrs = [a.strip() for a in args.emp_id_attrs.split(",") if a.strip()]
    rows = read_csv(args.csv)
    ad = read_ad(args, password)
    print(f"users.csv rows: {len(rows)} | AD accounts: {len(ad)} "
          f"({sum(not p['_disabled'] for p in ad)} enabled)")

    by_login, by_mail, by_code = defaultdict(list), defaultdict(list), defaultdict(list)
    for person in ad:
        if first(person, "sAMAccountName"):
            by_login[first(person, "sAMAccountName").lower()].append(person)
        for attr in ("mail", "userPrincipalName"):
            if first(person, attr):
                by_mail[first(person, attr).lower()].append(person)
        value, _ = emp_id_in_ad(person, id_attrs, code)
        if value:
            by_code[value].append(person)

    report, matched_dns = [], set()
    for row in rows:
        emp_id = row["Emp ID"].strip().upper()
        login = row["User ID"].strip().lower()
        mail = row["Mail ID"].strip().lower()
        found, how = [], ""
        for label, candidates in (("login", by_login.get(login, [])),
                                  ("email", by_mail.get(mail, [])),
                                  ("emp_id", by_code.get(emp_id, []))):
            if candidates:
                found, how = candidates, label
                break
        # Prefer an enabled account when the same key matches several.
        enabled = [p for p in found if not p["_disabled"]]
        pick = enabled if len(enabled) == 1 else found
        line = {
            "status": "NOT_IN_AD" if not found else ("AMBIGUOUS" if len(pick) > 1 else "FOUND"),
            "matched_by": how,
            "csv_emp_id": emp_id,
            "csv_login": login,
            "csv_mail": mail,
            "csv_name": row["Emp name"].strip(),
            "csv_dept": row["Dept"].strip(),
            "csv_designation": row["New Designation"].strip(),
        }
        if len(pick) == 1:
            p = pick[0]
            matched_dns.add(p["_dn"])
            ad_code, ad_code_attr = emp_id_in_ad(p, id_attrs, code)
            line.update({
                "ad_disabled": "yes" if p["_disabled"] else "no",
                "ad_login": first(p, "sAMAccountName"),
                "ad_mail": first(p, "mail"),
                "ad_name": first(p, "displayName"),
                "ad_emp_id": ad_code,
                "ad_emp_id_attr": ad_code_attr,
                "ad_dept": first(p, "department"),
                "ad_title": first(p, "title"),
                "emp_id_check": same(emp_id, ad_code),
                "login_check": same(login, first(p, "sAMAccountName")),
                "mail_check": same(mail, first(p, "mail")),
                "name_check": same(row["Emp name"], first(p, "displayName")),
                "dept_check": same(row["Dept"], first(p, "department")),
                "designation_check": same(row["New Designation"], first(p, "title")),
                "ad_dn": p["_dn"],
            })
        report.append(line)

    # Enabled AD accounts that no users.csv row points to.
    for p in ad:
        if p["_dn"] in matched_dns or p["_disabled"]:
            continue
        ad_code, ad_code_attr = emp_id_in_ad(p, id_attrs, code)
        report.append({
            "status": "AD_ONLY_WITH_EMP_ID" if ad_code else "AD_ONLY_NO_EMP_ID",
            "ad_disabled": "no",
            "ad_login": first(p, "sAMAccountName"),
            "ad_mail": first(p, "mail"),
            "ad_name": first(p, "displayName"),
            "ad_emp_id": ad_code,
            "ad_emp_id_attr": ad_code_attr,
            "ad_dept": first(p, "department"),
            "ad_title": first(p, "title"),
            "ad_created": first(p, "whenCreated")[:10],
            "ad_dn": p["_dn"],
        })

    columns = ["status", "matched_by", "csv_emp_id", "ad_emp_id", "ad_emp_id_attr", "emp_id_check",
               "csv_login", "ad_login", "login_check", "csv_mail", "ad_mail", "mail_check",
               "csv_name", "ad_name", "name_check", "csv_dept", "ad_dept", "dept_check",
               "csv_designation", "ad_title", "designation_check", "ad_disabled", "ad_created",
               "ad_dn"]
    order = {"NOT_IN_AD": 0, "AMBIGUOUS": 1, "FOUND": 2, "AD_ONLY_WITH_EMP_ID": 3,
             "AD_ONLY_NO_EMP_ID": 4}
    report.sort(key=lambda r: (order[r["status"]], r.get("csv_emp_id") or r.get("ad_login", "")))
    with open(args.out, "w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=columns, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(report)

    # Summary
    found = [r for r in report if r["status"] == "FOUND"]
    statuses = Counter(r["status"] for r in report)
    print("\nusers.csv people")
    print(f"  found in AD ............ {statuses['FOUND']}  (disabled in AD: "
          f"{sum(r['ad_disabled'] == 'yes' for r in found)})")
    print(f"  not in AD .............. {statuses['NOT_IN_AD']}")
    print(f"  more than one match .... {statuses['AMBIGUOUS']}")
    print(f"  matched by ............. {dict(Counter(r['matched_by'] for r in found))}")
    for label, key in (("Emp ID", "emp_id_check"), ("login ID", "login_check"),
                       ("email", "mail_check"), ("name", "name_check"),
                       ("department", "dept_check"), ("designation", "designation_check")):
        counts = Counter(r[key] for r in found)
        print(f"  {label:<12} MATCH {counts['MATCH']:>4} | DIFFERENT {counts['DIFFERENT']:>4} | "
              f"missing in AD {counts['MISSING_IN_AD'] + counts['BOTH_EMPTY']:>4}")
    print(f"  Emp ID found in AD attribute: "
          f"{dict(Counter(r['ad_emp_id_attr'] for r in found if r['ad_emp_id_attr']))}")
    print("\nenabled AD accounts not in users.csv")
    print(f"  with an Emp ID (probably staff missing from users.csv) .. {statuses['AD_ONLY_WITH_EMP_ID']}")
    print(f"  without (service / test / temp accounts?) ............... {statuses['AD_ONLY_NO_EMP_ID']}")
    print(f"\nDetails, one line per person: {args.out}")


if __name__ == "__main__":
    main()
