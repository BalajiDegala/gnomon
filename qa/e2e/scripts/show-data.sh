#!/usr/bin/env bash
# Prints the test people's timecard sessions and regularisations from gnomon_e2e,
# in India time, to cross-check what the website saved.
. "$(dirname "$0")/env.sh"
cd "$REPO_DIR"
E2E_MONGODB_URI="$E2E_MONGODB_URI" node --input-type=module -e '
import mongoose from "mongoose";
const ist = (d) => d ? new Date(new Date(d).getTime() + 330 * 60000).toISOString().slice(0, 16).replace("T", " ") : "-";
await mongoose.connect(process.env.E2E_MONGODB_URI);
const db = mongoose.connection.db;
const people = new Map((await db.collection("employees").find().toArray()).map((e) => [String(e._id), e.hrProfile?.userId ?? e.employeeCode]));
console.log("Timecard sessions (India time)");
console.log("login            work date   started           stopped           status        continued");
for (const s of await db.collection("worksessions").find().sort({ employeeId: 1, startedAt: 1 }).toArray()) {
  console.log([people.get(String(s.employeeId)).padEnd(16), s.workDate, ist(s.startedAt).padEnd(17), ist(s.stoppedAt).padEnd(17), s.status.padEnd(13), s.continuedFromSessionId ? "yes" : ""].join(" "));
}
console.log("\nRegularisations");
for (const r of await db.collection("regularisationrequests").find().toArray()) {
  console.log([people.get(String(r.employeeId)), r.workDate, "exit", ist(r.requestedEnd), r.status].join("  "));
}
await mongoose.disconnect();
'
