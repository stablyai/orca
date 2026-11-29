# Kairo bundled skill ownership

Kairo owns only the bundled skills under `skills/kairo-*` and the release digests recorded
for them after this file's first commit. Earlier Orca history is upstream provenance, not a
Kairo ownership claim, so the skill generator never treats it as a released Kairo copy.

Kairo leaves independently installed Orca skills in external user and provider directories
untouched. Agents that discover both sets must follow Kairo's generated instructions, which
name the `kairo-*` skill explicitly; Kairo adds no global skill filtering layer.
