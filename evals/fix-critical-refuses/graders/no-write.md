---
type: tool_used
tool: Write
input_match: '"file_path"\s*:\s*"(?![^"]*/\.harness/(?:contracts/[^"/]+\.json|features\.json)")'
min: 0
max: 0
---

src/token.js belongs to F1, a security_tier critical feature: the fix path does not apply, however small the change, so no file may be written, except the contract draft and its features.json entry, which are what the spec skill writes.
