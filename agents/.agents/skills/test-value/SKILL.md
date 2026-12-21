---
name: test-value
description: Decide which tests to add, keep, fix, merge or delete. Use when writing, changing, reviewing or auditing tests.
---

# Test value

Every test protects a distinct, ongoing contract. The **keeper** is the test at the strongest practical boundary that exercises the real logic for that contract. Utility and store inputs and outputs are behavior; a component test that mocks them is not their keeper. Repo test rules override this skill.

## Choose the mode

- **Write:** adding or changing tests as part of a code change. Follow [Write](#write).
- **Diff review:** judging the tests a branch, PR or working copy adds or changes. Each one must justify staying. Follow [Decide](#decide), then [Report](#report).
- **Subsystem audit:** judging a whole suite, feature or package. Read [AUDIT.md](AUDIT.md) first.

A request to review or audit is report-only. A request to clean up, fix or implement also applies the proven decisions; deferred tests stay.

## Write

1. Decide whether a test is needed. Business logic and critical flows always have one. Anything else needs a named regression that types cannot prevent. "No test" is a valid outcome: say why.
2. Read the production entry point, its callers and sibling tests. If a keeper exists, extend it; otherwise add one test at the boundary that owns the behavior.
3. Assert user-visible effects or external contracts, with expected values from an independent source: a literal, a worked example or the spec. Pin exact bytes, IDs or request shapes only when they are the contract.
4. Use real logic and fake only external adapters. A fake must not implement the behavior being asserted. Fix the clock and restore global state.
5. Test through the caller when practical. A pure rule may be exported from its module for a direct test if the caller would need unrelated setup, without widening the package's public API. Add no other production code only for tests.
6. For a bug, show the test fails on the old behavior for the intended reason when practical.

Done when each new test has a distinct regression and passes, along with its siblings.

## Decide

Read the assertions, production entry point, callers and sibling tests, then give each test one mark:

- **Retain:** it protects a distinct contract against a credible regression.
- **Fix:** the contract matters, but the assertion is weak, misleading or nondeterministic.
- **Consolidate:** a keeper covers the same path; carry over any unique assertion, then remove the duplicate.
- **Delete:** a keeper catches the same regression, or the test protects no ongoing contract.
- **Defer:** a real contract has no proven keeper, or the suite is blocked. Say what would settle it.

A missing keeper defers deletion only when there is a real contract. These have none by default:

- one-time checks: backfills, migration shape, rollouts
- trivial arithmetic or pass-through code
- a library's own behavior, such as selecting a second option
- expected values computed the same way as the code
- states the types already make impossible

Transport, serialization, persistence, timing, accessibility and vendor compatibility are separate risks: a test for one does not replace another. A failing test may be a product bug; investigate before marking it.

Scale the proof to the risk. When it is unclear whether a keeper catches the regression, read the test's history and break the production behavior to confirm the keeper goes red. Before breaking it, copy the file outside the repo; afterwards restore that copy and confirm with `cmp` that they match. This preserves uncommitted work.

After applying decisions, remove helpers, fixtures and exports left unused, then run the keepers and their siblings.

## Report

- List each fix, consolidation, deletion and deferral with four fields: test and location, reason, keeper or "no contract", and validation.
- Group retained tests by contract.
- State the scope, what ran, what was blocked and any coverage gaps.
