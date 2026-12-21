# Subsystem audit

Extends the Decide and Report sections of [SKILL.md](SKILL.md).

1. **Inventory.** List every suite that covers the subsystem, including those outside its folder. Done when each suite is listed.
2. **Baseline.** Run the suites and record pass, fail or blocked before judging value. A suite that cannot load is unverified: mark its tests Defer.
3. **Decide.** Work through one owner boundary at a time. Mark every test declaration, and each table row when rows protect different contracts. Done when every declaration has a mark or is listed as pending.
4. **Apply**, only when the request includes changes. Finish and validate one boundary before starting the next.
5. **Report.** Add the baseline, pending suites and declarations, and production and test line changes separately. Call the audit complete only when nothing is pending.
