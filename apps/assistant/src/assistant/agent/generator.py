"""Answer generation grounded on retrieved sections."""

import logging
from typing import Any, Literal, Protocol

from langchain_core.language_models import BaseChatModel
from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, SystemMessage
from pydantic import BaseModel, Field

from assistant.config import Settings, require_key
from assistant.knowledge.store import SearchResult

logger = logging.getLogger("assistant.generator")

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


CACHE_BREAKPOINT = {"type": "ephemeral"}


def build_messages(
    question: str, sections: list[SearchResult], cache_system_prompt: bool = False
) -> list[BaseMessage]:
    """The system prompt holds the rules and the sections, and the question
    comes last. With the same sections (full_context mode), the system prompt
    is byte-identical between questions, so `cache_system_prompt` marks it as a
    prompt cache breakpoint: later questions read it from the cache."""
    system = SYSTEM_PROMPT.format(sections=format_sections(sections))
    if cache_system_prompt:
        content: str | list[str | dict] = [
            {"type": "text", "text": system, "cache_control": CACHE_BREAKPOINT}
        ]
    else:
        content = system
    return [SystemMessage(content=content), HumanMessage(content=question)]


class LangChainAnswerGenerator:
    """A grounded, structured answer from any LangChain chat model."""

    def __init__(
        self,
        llm: BaseChatModel,
        method: Literal["function_calling", "json_schema"] | None = None,
        cache_system_prompt: bool = False,
    ):
        options: dict[str, Any] = {"method": method} if method else {}
        # include_raw keeps the provider's message, whose usage says whether
        # the prompt cache was read.
        self._llm = llm.with_structured_output(GeneratedAnswer, include_raw=True, **options)
        self._cache_system_prompt = cache_system_prompt

    def generate(self, question: str, sections: list[SearchResult]) -> GeneratedAnswer:
        result = self._llm.invoke(build_messages(question, sections, self._cache_system_prompt))
        log_usage(result.get("raw"))
        if result.get("parsing_error") is not None:
            raise result["parsing_error"]
        answer = result.get("parsed")
        if not isinstance(answer, GeneratedAnswer):
            raise ValueError("The model returned no structured answer")
        return answer


def log_usage(raw: AIMessage | None) -> None:
    """Logs the tokens of one answer, including what the prompt cache served."""
    usage = getattr(raw, "usage_metadata", None)
    if not usage:
        return
    details = usage.get("input_token_details") or {}
    logger.info(
        "tokens: %d in (%d from cache, %d written to cache), %d out",
        usage.get("input_tokens", 0),
        details.get("cache_read") or 0,
        cache_writes(details),
        usage.get("output_tokens", 0),
    )


CACHE_WRITE_KEYS = ("cache_creation", "ephemeral_5m_input_tokens", "ephemeral_1h_input_tokens")


def cache_writes(details: dict) -> int:
    """Tokens written to the cache. When the API breaks writes down by cache
    lifetime, langchain-anthropic moves them from `cache_creation` (set to 0)
    to one key per lifetime, so all three are added."""
    return sum(details.get(key) or 0 for key in CACHE_WRITE_KEYS)


def make_answer_generator(settings: Settings) -> LangChainAnswerGenerator:
    """Builds the generator for CHAT_PROVIDER. Provider packages are imported
    here, so an unused provider costs nothing at startup."""
    provider = settings.chat_provider
    model = settings.resolved_chat_model

    if provider == "anthropic":
        from langchain_anthropic import ChatAnthropic

        llm = ChatAnthropic(
            model=model,
            api_key=require_key(
                settings.anthropic_api_key, "ANTHROPIC_API_KEY", "CHAT_PROVIDER", provider
            ),
            max_tokens=16_000,
            timeout=REQUEST_TIMEOUT_SECONDS,
            max_retries=MAX_RETRIES,
            effort=REASONING_EFFORT,
            # If a safety classifier declines, the API retries on a fallback
            # model inside the same call. Without streaming, the response
            # leaves out the declined partial output, so the parser only sees
            # the fallback model's JSON.
            betas=["server-side-fallback-2026-07-01"],
            model_kwargs={"fallbacks": "default"},
        )
        # Claude Opus 5.5 rejects forced tool use, which "function_calling"
        # relies on: use Claude's native structured outputs instead. Claude
        # caches a prompt only at an explicit breakpoint, which pays off only
        # when the prompt repeats: in full_context mode. (OpenAI and Gemini
        # cache a repeated prefix on their own.)
        return LangChainAnswerGenerator(
            llm,
            method="json_schema",
            cache_system_prompt=settings.retrieval_mode == "full_context",
        )

    if provider == "openai":
        from langchain_openai import ChatOpenAI

        llm = ChatOpenAI(
            model=model,
            api_key=require_key(
                settings.openai_api_key, "OPENAI_API_KEY", "CHAT_PROVIDER", provider
            ),
            use_responses_api=True,
            # Questions may hold health data; nothing here reads them back.
            store=False,
            timeout=REQUEST_TIMEOUT_SECONDS,
            max_retries=MAX_RETRIES,
            reasoning_effort=REASONING_EFFORT,
        )
        return LangChainAnswerGenerator(llm, method="json_schema")

    from langchain_google_genai import ChatGoogleGenerativeAI

    llm = ChatGoogleGenerativeAI(
        model=model,
        temperature=0,
        google_api_key=settings.google_api_key,
        timeout=REQUEST_TIMEOUT_SECONDS,
        max_retries=MAX_RETRIES,
    )
    return LangChainAnswerGenerator(llm)
