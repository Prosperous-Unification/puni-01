---
puni-doc-type: product
---

# Score a round

Your input holds the `goal`, what the ends of the `impact` scale mean, and the `questions` to score
with the `facts` they rest on. Work in a new session that asked none of them. A session handed this
task gives it to a new agent. Read the sources yourself and change no file.

Reply with one entry in `scores` for each question, adding none, its `point` the question's id:

- `impact`: from 1 to 10, what a wrong answer costs.
- `rationale`: the consequence behind that number.
- `weights`: a whole number from 0 for each option, and `other` for any answer not offered. Together
  they say how likely the owner, knowing everything relevant, would choose each. They may not all be 0.
  Where two come first together nothing is recommended, and the question is the owner's to answer.

And with `direction`: its `rationale`, the way the likely answers point and why, and the `risks` that
remain.

Keep credentials, addresses, paths of this host and personal data out of your reply.
