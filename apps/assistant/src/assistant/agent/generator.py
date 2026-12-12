"""Answer generation grounded on retrieved sections."""

from typing import Literal, Protocol

from langchain_core.language_models import BaseChatModel
from langchain_core.prompts import ChatPromptTemplate
from pydantic import BaseModel, Field

from assistant.config import Settings, require_key
from assistant.knowledge.store import SearchResult

# Questions wait at most 120 s in assistant_queue and the worker answers one at
# a time, so a slow answer must not make the questions behind it expire. Two
# attempts of 40 s stay under that.
REQUEST_TIMEOUT_SECONDS = 40
MAX_RETRIES = 1
REASONING_EFFORT = "low"
"""Answers are three sentences from sections the model is given, so low effort
keeps WhatsApp latency down. Measure with `assistant-eval --agent` before
raising it."""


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


class LangChainAnswerGenerator:
    """A grounded, structured answer from any LangChain chat model."""

    def __init__(
        self,
        llm: BaseChatModel,
        method: Literal["function_calling", "json_schema"] | None = None,
    ):
        prompt = ChatPromptTemplate.from_messages(
            [("system", SYSTEM_PROMPT), ("human", "{question}")]
        )
        options = {"method": method} if method else {}
        self._chain = prompt | llm.with_structured_output(GeneratedAnswer, **options)

    def generate(self, question: str, sections: list[SearchResult]) -> GeneratedAnswer:
        return self._chain.invoke({"question": question, "sections": format_sections(sections)})


def make_answer_generator(settings: Settings) -> LangChainAnswerGenerator:
    llm = make_chat_model(settings)
    if settings.chat_provider == "anthropic":
        # Claude Opus 5.5 rejects forced tool use, which "function_calling"
        # relies on: use Claude's native structured outputs instead.
        return LangChainAnswerGenerator(llm, method="json_schema")
    if settings.chat_provider == "openai":
        return LangChainAnswerGenerator(llm, method="json_schema")
    return LangChainAnswerGenerator(llm)


def make_chat_model(
    settings: Settings,
    *,
    timeout: float = REQUEST_TIMEOUT_SECONDS,
    max_retries: int = MAX_RETRIES,
    max_tokens: int = 16_000,
) -> BaseChatModel:
    """The chat model for CHAT_PROVIDER, shared by the answer generator and the
    question rewriter, which asks for a shorter budget. Provider packages are
    imported here, so an unused provider costs nothing at startup."""
    provider = settings.chat_provider
    model = settings.resolved_chat_model

    if provider == "anthropic":
        from langchain_anthropic import ChatAnthropic

        return ChatAnthropic(
            model=model,
            api_key=require_key(
                settings.anthropic_api_key, "ANTHROPIC_API_KEY", "CHAT_PROVIDER", provider
            ),
            max_tokens=max_tokens,
            timeout=timeout,
            max_retries=max_retries,
            effort=REASONING_EFFORT,
            # If a safety classifier declines, the API retries on a fallback
            # model inside the same call. Without streaming, the response
            # leaves out the declined partial output, so the parser only sees
            # the fallback model's JSON.
            betas=["server-side-fallback-2026-07-01"],
            model_kwargs={"fallbacks": "default"},
        )

    if provider == "openai":
        from langchain_openai import ChatOpenAI

        return ChatOpenAI(
            model=model,
            api_key=require_key(
                settings.openai_api_key, "OPENAI_API_KEY", "CHAT_PROVIDER", provider
            ),
            use_responses_api=True,
            # Questions may hold health data; nothing here reads them back.
            store=False,
            max_tokens=max_tokens,
            timeout=timeout,
            max_retries=max_retries,
            reasoning_effort=REASONING_EFFORT,
        )

    from langchain_google_genai import ChatGoogleGenerativeAI

    return ChatGoogleGenerativeAI(
        model=model,
        temperature=0,
        google_api_key=settings.google_api_key,
        max_output_tokens=max_tokens,
        timeout=timeout,
        max_retries=max_retries,
    )
