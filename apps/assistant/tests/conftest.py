import os

import pytest

# Integration tests run only when their service is available (CI provides both).
SERVICES = {
    "db": "TEST_DATABASE_URL",
    "amqp": "TEST_RABBITMQ_URL",
}


def pytest_collection_modifyitems(config, items):
    for marker, variable in SERVICES.items():
        if os.environ.get(variable):
            continue
        skip = pytest.mark.skip(reason=f"{variable} not set")
        for item in items:
            if marker in item.keywords:
                item.add_marker(skip)
