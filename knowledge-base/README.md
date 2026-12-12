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
`expected` is set and `handoff` otherwise. An optional `history` lists earlier turns (`question` and `reply`) for a
follow-up such as "e no domingo?": the agent evaluation passes them to the graph, which rewrites
the question with them, and the retrieval metrics leave these cases out. The set measures retrieval quality (hit rate and
MRR) and the agent's routing whenever the chunking, embedding model, prompt or threshold
changes.
