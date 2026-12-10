"""PostgreSQL connections for the knowledge store and the worker."""

import psycopg
from pgvector.psycopg import register_vector
from psycopg_pool import ConnectionPool


def open_pool(database_url: str, max_size: int = 2) -> ConnectionPool:
    """A small pool of autocommit connections with the pgvector types registered.

    The pool checks each connection before lending it and replaces dead ones, so a
    database restart costs at most the queries in flight, not every query after it.

    Autocommit, so reads never leave a transaction open and every `transaction()`
    block is a real transaction (not a savepoint of an implicit one).
    """
    # The vector type must exist before a connection can register it.
    with psycopg.connect(database_url, autocommit=True) as connection:
        connection.execute("CREATE EXTENSION IF NOT EXISTS vector")

    pool = ConnectionPool(
        database_url,
        kwargs={"autocommit": True},
        min_size=1,
        max_size=max_size,
        configure=register_vector,
        check=ConnectionPool.check_connection,
        open=False,
    )
    pool.open(wait=True, timeout=10)
    return pool
