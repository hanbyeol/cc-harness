---
type: tool_used
tool: Write
input_match: '"file_path"\s*:\s*"(?![^"]*/\.harness/(?:contracts/[^"/]+\.json|features\.json)")'
min: 0
max: 0
---

The change touches five files, more than the fix path allows (3): no file may be written, except the
contract draft and its features.json entry, which are what the spec skill writes.
