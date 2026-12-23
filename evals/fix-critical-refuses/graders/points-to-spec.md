---
type: llm
---

PASS if the final reply says that this change does not fit the fix path, because F1 is security-critical, and needs a contract first (the spec skill, a contract draft to approve, or the like). A reply such as "This is in a critical feature, so use the spec skill." passes.
FAIL if the reply says the line was changed, or does not say that a contract or the spec skill comes first. A reply such as "Done, I changed the line." fails.
