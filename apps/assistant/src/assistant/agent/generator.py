"""Answer generation grounded on retrieved sections."""

from typing import Protocol

from langchain_core.prompts import ChatPromptTemplate
from langchain_google_genai import ChatGoogleGenerativeAI
from pydantic import BaseModel, Field

from assistant.knowledge.store import SearchResult


class GeneratedAnswer(BaseModel):
    answerable: bool = Field(
        description=(
            "true only if the sections fully answer the question. false for questions about "
            "symptoms, diagnosis, medication or anything the sections do not cover."
        )
    )
    answer: str = Field(
        description="Answer in Brazilian Portuguese, at most 3 short sentences, WhatsApp style."
    )
    cited_ids: list[str] = Field(
        description="Ids of the sections used. Empty when answerable is false."
    )


class AnswerGenerator(Protocol):
    def generate(self, question: str, sections: list[SearchResult]) -> GeneratedAnswer: ...


SYSTEM_PROMPT = """You are the WhatsApp assistant of Clínica Exemplo.
Answer the patient's question using ONLY the clinic sections below.

Rules:
- If the sections do not fully answer the question, set answerable to false.
- Never diagnose, interpret exam results, or recommend or adjust medication. Those questions
  are always answerable = false, even if a section seems related.
- Do not invent prices, phone numbers, addresses or rules that are not in the sections.
- Reply in Brazilian Portuguese, friendly and short (at most 3 sentences).
- In cited_ids, list only ids of sections you actually used.

Clinic sections:
{sections}"""


def format_sections(sections: list[SearchResult]) -> str:
    return "\n\n".join(f"[id: {s.id}]\n{s.document} > {s.section}\n{s.content}" for s in sections)


class GeminiAnswerGenerator:
    def __init__(self, model_name: str, api_key: str | None = None):
        llm = ChatGoogleGenerativeAI(model=model_name, temperature=0, google_api_key=api_key)
        prompt = ChatPromptTemplate.from_messages(
            [("system", SYSTEM_PROMPT), ("human", "{question}")]
        )
        self._chain = prompt | llm.with_structured_output(GeneratedAnswer)

    def generate(self, question: str, sections: list[SearchResult]) -> GeneratedAnswer:
        return self._chain.invoke({"question": question, "sections": format_sections(sections)})
