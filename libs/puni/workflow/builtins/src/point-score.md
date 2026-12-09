---
puni-doc-type: product
---

# Score points

Your input is the `subject`, the `criteria` and the `points`. Work in a new session that found none
of them. A session handed this task gives it to a new agent, with the
`model` and `effort` the subject names. Read the evidence yourself. Reply with one entry in `scores` for each point, adding no points:

Every number is a percentage, a whole number from 0 to 100.

- `impact`: 0 for no effect, 10 for a small, local one, up to 100 for the worst the evidence supports.
- `rationale`: the consequence behind that number.
- `weights`: one for each option, and `other` for any answer not offered, adding to exactly 100: how likely
  the owner, fully informed, would choose each. With no known answers, reply with empty `weights`
  and an `other` weight of 100.
