# Permanent tests

Add permanent tests after the owner confirms the behavior and requests coverage.
Keep exploratory probes outside the checkout. If an existing test is confirmed to
cover tentative behavior or implementation details, archive it under
`tests/quarantine/` with a `.quarantined` suffix. Record its original path, reason
and removal condition in the `quarantined` section of
[`tests/test-policy.json`](../tests/test-policy.json). Remove that archive when the
confirmed behavior has replacement coverage or the feature is rewritten.

## Owner-confirmed coverage

| Confirmed behavior                                                                    | Existing coverage                                                                                                  | Acceptance                                                                                                                                                        |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Question timeouts and delayed chat input events preserve newer requests.              | `tests/agent-input-ordering.test.ts` · “reconciles delayed question snapshots and expirations with newer requests” | November 29 approval recorded in Project Records task `PRI-20261205-TEST-POLICY`.                                                                                 |
| The comment gate validates current source, including across a source-language rename. | `tests/quality-lint.test.ts` · “checks current comment tokens in tracked and untracked source”                     | November 29 approval in `PRI-20261205-TEST-POLICY` covered the original check against the Git base. The current owner request extends the gate to current source. |

The inherited section records the 165 test files and 542 static case definitions
at `8d2337c9`. The two entries above identify specific cases. The other
inherited cases still need a disposition. Keep required quality, safety, and
release coverage running while that review is open. The quarantine inventory is
currently empty.

## Changing the suite

`npm test` and `npm run check` validate the permanent test inventory before running
the suite. The guard fingerprints static test declarations and reports the
required digest when a declaration changes. Record the digest and a stable owner
acceptance reference in the `approved` section. For a file that already has an
inherited entry, the approval must identify the cases it covers. Leave the
inherited entry as a record of the rest of that file. Assertion changes and
generated inputs also need review because the digest covers declarations.

Vitest excludes the quarantine folder. The suffix keeps archived tests outside
Node's filename discovery. The permanent inventory also excludes the folder.
Node's existing Project Records runtime suite keeps its explicit entry point.
