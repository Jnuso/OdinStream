"""Exercise the transaction boundary used by account-scoped database operations."""

import unittest
from contextlib import contextmanager
from unittest.mock import Mock, patch
from uuid import uuid4

from app.db import user_connection


class DatabaseSessionTest(unittest.TestCase):
    def test_failed_operation_rolls_back_before_the_connection_is_reused(self):
        first_user, second_user = str(uuid4()), str(uuid4())
        original_factory, custom_factory = object(), object()
        connection = Mock(row_factory=original_factory)
        pool = Mock()
        events = []

        @contextmanager
        def borrow():
            events.append("borrow")
            try:
                yield connection
            finally:
                self.assertIs(connection.row_factory, original_factory)
                events.append("return")

        @contextmanager
        def transaction():
            events.append("begin")
            try:
                yield
            except RuntimeError:
                events.append("rollback")
                raise
            else:
                events.append("commit")

        def execute(query, params=()):
            events.append((query, params))

        pool.connection.side_effect = borrow
        connection.transaction.side_effect = transaction
        connection.execute.side_effect = execute

        with patch("app.db.get_pool", return_value=pool):
            with self.assertRaisesRegex(RuntimeError, "caller failed"):
                with user_connection("postgresql://example.test/db", first_user, row_factory=custom_factory) as conn:
                    self.assertIs(conn, connection)
                    self.assertIs(conn.row_factory, custom_factory)
                    raise RuntimeError("caller failed")

            with user_connection("postgresql://example.test/db", second_user) as conn:
                self.assertIs(conn, connection)
                self.assertIs(conn.row_factory, original_factory)

        self.assertEqual(events, [
            "borrow", "begin",
            ("set local role odin_api", ()),
            ("select set_config('app.user_id', %s, true)", (first_user,)),
            "rollback", "return",
            "borrow", "begin",
            ("set local role odin_api", ()),
            ("select set_config('app.user_id', %s, true)", (second_user,)),
            "commit", "return",
        ])
