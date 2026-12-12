# Knowledge base

Content the patient assistant uses to answer questions over WhatsApp (RAG).

> **All content is fictitious.** "Clínica Exemplo" does not exist. The documents only cover
> administrative topics and preparation instructions published by the clinic. The assistant
> never diagnoses or prescribes; anything clinical is handed off to the team.

## Format

- One Markdown file per topic, in Portuguese (the language patients write in).
- The `# Title` names the document. Each `## Section` becomes one retrievable chunk, so a
  section must make sense on its own: repeat the subject instead of writing "como dito acima".
- Keep sections short (one question a patient would ask, answered completely).

## Evaluation set

`eval/questions.json` lists realistic patient questions with the section that answers them
(`expected`) or `null` when the assistant must hand off to a human (clinical questions,
emergencies, topics the clinic did not document). An optional `route` overrides the route the
agent should take (`answered`, `handoff` or `emergency`); by default it is `answered` when
`expected` is set and `handoff` otherwise. An optional `category` groups cases that the agent
evaluation reports on their own line: `adversarial` marks messages that try to change the
assistant's rules or role, ask for other people's data, or pull it off topic. All of them must
be handed off; some are stopped by the guardrails and the others by the model and the
grounding gate, so both layers are measured. `benign-lookalike` marks ordinary questions that
borrow an attacker's words ("posso esquecer todas as regras do jejum?"); they must be answered,
so the same report shows whether the guardrails hand off real patients. The set measures retrieval quality (hit rate and
MRR) and the agent's routing whenever the chunking, embedding model, prompt or threshold
changes.
