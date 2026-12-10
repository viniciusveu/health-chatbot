import json

import pytest

from assistant.worker.contract import (
    InvalidMessageError,
    nest_queue_arguments,
    parse_question,
    send_message_packet,
)


def packet(data, pattern="assistant-question") -> bytes:
    return json.dumps({"pattern": pattern, "data": data}).encode()


VALID = {"eventId": 42, "contact": "+5511999999999", "question": "Precisa de jejum?"}


def test_parses_the_event_published_by_chatbot_core():
    question = parse_question(packet({**VALID, "followUp": "Responda sim ou não."}))

    assert question.event_id == 42
    assert question.contact == "+5511999999999"
    assert question.question == "Precisa de jejum?"
    assert question.follow_up == "Responda sim ou não."


def test_follow_up_is_optional():
    assert parse_question(packet(VALID)).follow_up is None


@pytest.mark.parametrize(
    "body",
    [
        b"not json",
        b"\xff\xfe",
        json.dumps(["assistant-question"]).encode(),
        packet(VALID, pattern="send-message"),
        packet(None),
        packet({**VALID, "eventId": "abc"}),
        packet({**VALID, "contact": "11999999999"}),
        packet({**VALID, "question": ""}),
        packet({"eventId": 1, "contact": "+5511999999999"}),
    ],
)
def test_rejects_messages_that_can_never_be_processed(body):
    with pytest.raises(InvalidMessageError):
        parse_question(body)


def test_validation_errors_do_not_leak_the_patient_message():
    secret = "tenho HIV, posso doar sangue?"
    with pytest.raises(InvalidMessageError) as error:
        parse_question(packet({**VALID, "contact": "11-98765", "question": secret, "eventId": "x"}))

    message = str(error.value)
    assert "contact" in message
    assert "eventId" in message
    assert "11-98765" not in message
    assert error.value.__cause__ is None


def test_send_message_packet_matches_the_message_worker_dto():
    body = send_message_packet("+5511999999999", "Olá, ação concluída.", 42)

    assert json.loads(body) == {
        "pattern": "send-message",
        "data": {"message": "Olá, ação concluída.", "contact": "+5511999999999", "eventId": 42},
    }
    assert "ação".encode() in body


def test_queue_arguments_match_generate_queue_options():
    assert nest_queue_arguments("assistant_queue") == {
        "x-dead-letter-exchange": "",
        "x-dead-letter-routing-key": "assistant_queue.dlq",
        "x-message-ttl": 120_000,
    }
