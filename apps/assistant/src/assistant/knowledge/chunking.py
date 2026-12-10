"""Turns the Markdown knowledge base into retrievable chunks.

Each `## Section` becomes one chunk. The text that is embedded starts with
the document title and section heading ("contextual chunk header"), so a
chunk such as "Como cancelar" is still found by "cancelar consulta na
clínica" even when the body never repeats the subject.
"""

import hashlib
import re
import unicodedata
from dataclasses import dataclass
from pathlib import Path

from langchain_text_splitters import MarkdownHeaderTextSplitter

_SPLITTER = MarkdownHeaderTextSplitter(
    headers_to_split_on=[("#", "document"), ("##", "section")],
    strip_headers=True,
)


@dataclass(frozen=True)
class Chunk:
    id: str
    source: str
    document: str
    section: str
    content: str

    @property
    def text(self) -> str:
        """Text sent to the embedding model."""
        return f"{self.document} > {self.section}\n\n{self.content}"

    def fingerprint(self, embedding_model: str, dimensions: int) -> str:
        """Changes whenever the chunk must be embedded again."""
        payload = f"{embedding_model}:{dimensions}:{self.text}"
        return hashlib.sha256(payload.encode("utf-8")).hexdigest()


class KnowledgeBaseError(ValueError):
    """The knowledge base does not follow the expected format."""


def slugify(value: str) -> str:
    ascii_value = unicodedata.normalize("NFKD", value).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]+", "-", ascii_value.lower()).strip("-")


def chunk_markdown(markdown: str, source: str) -> list[Chunk]:
    """Splits one Markdown document into one chunk per `##` section.

    Text between the title and the first section (for example, a note that
    applies to the whole document) is prepended to every section.
    """
    # The splitter merges sections with the same heading, so duplicates are
    # checked on the raw headings first.
    headings = [slugify(h) for h in re.findall(r"^##\s+(.+?)\s*$", markdown, re.MULTILINE)]
    duplicated = {h for h in headings if headings.count(h) > 1}
    if duplicated:
        raise KnowledgeBaseError(f"{source}: duplicated section(s) {sorted(duplicated)}")

    parts = _SPLITTER.split_text(markdown)
    titles = {part.metadata.get("document") for part in parts} - {None}
    if len(titles) != 1:
        raise KnowledgeBaseError(f"{source}: expected exactly one '# Title'")
    title = titles.pop()

    preamble = "\n".join(
        part.page_content for part in parts if "section" not in part.metadata
    ).strip()

    chunks: list[Chunk] = []
    stem = Path(source).stem
    for part in parts:
        section = part.metadata.get("section")
        if not section:
            continue

        chunk_id = f"{stem}#{slugify(section)}"
        content = part.page_content.strip()
        if preamble:
            content = f"{preamble}\n\n{content}"
        chunks.append(Chunk(chunk_id, source, title, section, content))

    if not chunks:
        raise KnowledgeBaseError(f"{source}: no '## Section' found")
    return chunks


def load_knowledge_base(directory: Path) -> list[Chunk]:
    """Loads every Markdown document of the knowledge base, except README.md."""
    files = sorted(p for p in directory.glob("*.md") if p.name.lower() != "readme.md")
    if not files:
        raise KnowledgeBaseError(f"No Markdown documents in {directory}")

    return [
        chunk
        for path in files
        for chunk in chunk_markdown(path.read_text(encoding="utf-8"), path.name)
    ]
